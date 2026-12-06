//! Read-only asset inspector for stock TF2 models and installed custom packs.
//!
//! Reads `.mdl`/`.vvd`/`.dx90.vtx`/`.vmt`/`.vtf` and audio files directly from
//! the player's own TF2 VPK archives and the active profile's stored custom
//! packs without modifying any live or library file.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::apply::manifest_source_path;
use crate::archive::read_regular_file_bounded_within;
use crate::finder::normalize_tf2_root;
use crate::model_mesh::{
    decode_source_model, encode_base64, normalize_virtual_asset_path, DecodedSourceModel,
    ModelMeshError, SourceAssetStore, MAX_VTF_BYTES,
};
use crate::mods::{mod_payload_root, pack_files};
use crate::profile::{load_manifest, ProfileFile, ProfileManifest};
use crate::vpk::{map_vpk_entries, read_vpk_entry, with_directory_memo, VpkEntryLocation};
use crate::vtf_read::decode_vtf_frame0_with_max_dimension;

const MAX_INSPECT_MODELS: usize = 256;
const MAX_INSPECT_TEXTURES: usize = 256;
const MAX_INSPECT_SOUNDS: usize = 256;
const MAX_SOUND_PREVIEW_BYTES: usize = 8 * 1024 * 1024;
const MAX_TEXTURE_PREVIEW_DIM: u32 = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInspectModelEntry {
    pub path: String,
    pub label: String,
    /// True when the same virtual path exists in stock TF2 (`tf2_misc_dir.vpk`),
    /// so the viewer can offer a Mod vs Stock comparison toggle.
    pub has_stock_counterpart: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInspectAssetEntry {
    pub path: String,
    pub label: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInspectInventory {
    pub mod_id: String,
    pub mod_name: String,
    pub pack: String,
    pub models: Vec<ModInspectModelEntry>,
    pub textures: Vec<ModInspectAssetEntry>,
    pub sounds: Vec<ModInspectAssetEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInspectTexture {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub frames: u16,
    pub rgba_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInspectSound {
    pub path: String,
    pub mime: String,
    pub data_b64: String,
    pub bytes: usize,
}

struct StockTf2Store {
    misc_dir: PathBuf,
    misc_entries: BTreeMap<String, VpkEntryLocation>,
    textures_dir: PathBuf,
    textures_entries: BTreeMap<String, VpkEntryLocation>,
}

impl StockTf2Store {
    fn open(tf2_root: &Path) -> Self {
        let root = normalize_tf2_root(tf2_root).unwrap_or_else(|_| tf2_root.to_path_buf());
        let tf_dir = root.join("tf");
        let misc_dir = tf_dir.join("tf2_misc_dir.vpk");
        let textures_dir = tf_dir.join("tf2_textures_dir.vpk");
        let misc_entries = with_directory_memo(|| map_vpk_entries(&misc_dir).unwrap_or_default());
        let textures_entries =
            with_directory_memo(|| map_vpk_entries(&textures_dir).unwrap_or_default());
        Self {
            misc_dir,
            misc_entries,
            textures_dir,
            textures_entries,
        }
    }

    fn contains(&self, virtual_path: &str) -> bool {
        let key = normalize_virtual_asset_path(virtual_path);
        self.misc_entries.contains_key(&key) || self.textures_entries.contains_key(&key)
    }
}

impl SourceAssetStore for StockTf2Store {
    fn read_asset(&self, virtual_path: &str, max_bytes: usize) -> Option<Vec<u8>> {
        let key = normalize_virtual_asset_path(virtual_path);
        if let Some(entry) = self.misc_entries.get(&key) {
            if entry.total_len() <= max_bytes {
                if let Ok(bytes) = read_vpk_entry(&self.misc_dir, entry) {
                    return Some(bytes);
                }
            }
        }
        if let Some(entry) = self.textures_entries.get(&key) {
            if entry.total_len() <= max_bytes {
                if let Ok(bytes) = read_vpk_entry(&self.textures_dir, entry) {
                    return Some(bytes);
                }
            }
        }
        None
    }
}

enum ModPackSource {
    Folder {
        profiles_dir: PathBuf,
        files: BTreeMap<String, PathBuf>,
    },
    Vpk {
        vpk_path: PathBuf,
        entries: BTreeMap<String, VpkEntryLocation>,
    },
}

impl ModPackSource {
    fn open(
        profiles_dir: &Path,
        manifest: &ProfileManifest,
        mod_id: &str,
    ) -> Result<(String, String, Self), ModelMeshError> {
        let record = manifest
            .mods
            .iter()
            .find(|m| m.id == mod_id)
            .ok_or_else(|| {
                ModelMeshError(format!("Mod '{mod_id}' was not found in this profile."))
            })?;
        let root = mod_payload_root(record).map_err(|err| {
            ModelMeshError(format!("Could not locate mod files: {}", err.message()))
        })?;
        let prefix = format!("{root}/");
        let files = pack_files(manifest, &record.pack);
        let original = record.inactive_pack.as_deref().unwrap_or(&record.pack);
        let is_vpk = original.to_ascii_lowercase().ends_with(".vpk");

        if is_vpk {
            let file = files.into_iter().find(|f| f.path == root).ok_or_else(|| {
                ModelMeshError("Saved VPK pack is missing from the profile.".into())
            })?;
            let vpk_path =
                manifest_source_path(profiles_dir, &manifest.id, &file).map_err(|err| {
                    ModelMeshError(format!("Could not read saved VPK: {}", err.message()))
                })?;
            let entries = map_vpk_entries(&vpk_path).map_err(|err| {
                ModelMeshError(format!("Could not inspect VPK pack: {}", err.message()))
            })?;
            return Ok((
                record.name.clone(),
                original.to_string(),
                Self::Vpk { vpk_path, entries },
            ));
        }

        let mut map = BTreeMap::new();
        for file in files {
            if let Some(rel) = file.path.strip_prefix(&prefix) {
                if let Ok(source_path) = manifest_source_path(profiles_dir, &manifest.id, &file) {
                    map.insert(normalize_virtual_asset_path(rel), source_path);
                }
            }
        }
        Ok((
            record.name.clone(),
            original.to_string(),
            Self::Folder {
                profiles_dir: profiles_dir.to_path_buf(),
                files: map,
            },
        ))
    }

    fn list_paths_with_sizes(&self) -> Vec<(String, u64)> {
        match self {
            Self::Folder { files, .. } => files
                .iter()
                .map(|(virt, path)| {
                    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
                    (virt.clone(), size)
                })
                .collect(),
            Self::Vpk { entries, .. } => entries
                .iter()
                .map(|(virt, loc)| (virt.clone(), loc.total_len() as u64))
                .collect(),
        }
    }

    fn read_member(&self, virtual_path: &str, max_bytes: usize) -> Option<Vec<u8>> {
        let key = normalize_virtual_asset_path(virtual_path);
        match self {
            Self::Folder {
                profiles_dir,
                files,
            } => {
                let path = files.get(&key)?;
                read_regular_file_bounded_within(profiles_dir, path, max_bytes as u64)
                    .ok()
                    .flatten()
            }
            Self::Vpk { vpk_path, entries } => {
                let entry = entries.get(&key)?;
                if entry.total_len() > max_bytes {
                    return None;
                }
                read_vpk_entry(vpk_path, entry).ok()
            }
        }
    }
}

struct OverlayAssetStore<'a> {
    mod_pack: &'a ModPackSource,
    stock: &'a StockTf2Store,
}

impl SourceAssetStore for OverlayAssetStore<'_> {
    fn read_asset(&self, virtual_path: &str, max_bytes: usize) -> Option<Vec<u8>> {
        self.mod_pack
            .read_member(virtual_path, max_bytes)
            .or_else(|| self.stock.read_asset(virtual_path, max_bytes))
    }
}

fn friendly_asset_label(virtual_path: &str) -> String {
    let file_name = virtual_path.rsplit('/').next().unwrap_or(virtual_path);
    let stem = file_name
        .rsplit_once('.')
        .map(|(left, _)| left)
        .unwrap_or(file_name);
    stem.replace('_', " ")
}

fn is_valid_stock_model_path(path: &str) -> bool {
    let norm = normalize_virtual_asset_path(path);
    norm.starts_with("models/") && norm.ends_with(".mdl") && !norm.contains("..")
}

/// Load a stock Source 1 model directly from the player's local TF2 VPKs.
pub fn load_stock_tf2_model(
    tf2_root: &Path,
    model_path: &str,
) -> Result<DecodedSourceModel, ModelMeshError> {
    if !is_valid_stock_model_path(model_path) {
        return Err(ModelMeshError("Invalid TF2 model path.".into()));
    }
    let stock = StockTf2Store::open(tf2_root);
    decode_source_model(&stock, model_path)
}

/// List models, textures, and sounds inside one installed custom pack.
pub fn inspect_profile_mod(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    mod_id: &str,
) -> Result<ModInspectInventory, ModelMeshError> {
    let manifest = load_manifest(profiles_dir, profile_id)
        .map_err(|err| ModelMeshError(format!("Could not read profile: {}", err.message())))?;
    let (mod_name, pack, mod_source) = ModPackSource::open(profiles_dir, &manifest, mod_id)?;
    let stock = StockTf2Store::open(tf2_root);

    let all_paths = mod_source.list_paths_with_sizes();
    let path_set: BTreeSet<&str> = all_paths.iter().map(|(p, _)| p.as_str()).collect();

    let mut models = Vec::new();
    let mut textures = Vec::new();
    let mut sounds = Vec::new();
    let mut truncated = false;

    for (path, bytes) in &all_paths {
        if path.starts_with("models/") && path.ends_with(".mdl") {
            let stem = &path[..path.len() - 4];
            // Only list models that have their geometry companion (in the mod or stock TF2).
            let has_vvd = path_set.contains(format!("{stem}.vvd").as_str())
                || stock.contains(&format!("{stem}.vvd"));
            if !has_vvd {
                continue;
            }
            if models.len() >= MAX_INSPECT_MODELS {
                truncated = true;
                continue;
            }
            models.push(ModInspectModelEntry {
                path: path.clone(),
                label: friendly_asset_label(path),
                has_stock_counterpart: stock.contains(path),
            });
        } else if path.starts_with("materials/") && path.ends_with(".vtf") {
            if textures.len() >= MAX_INSPECT_TEXTURES {
                truncated = true;
                continue;
            }
            textures.push(ModInspectAssetEntry {
                path: path.clone(),
                label: friendly_asset_label(path),
                bytes: *bytes,
            });
        } else if path.starts_with("sound/")
            && (path.ends_with(".wav") || path.ends_with(".mp3") || path.ends_with(".ogg"))
        {
            if sounds.len() >= MAX_INSPECT_SOUNDS {
                truncated = true;
                continue;
            }
            sounds.push(ModInspectAssetEntry {
                path: path.clone(),
                label: friendly_asset_label(path),
                bytes: *bytes,
            });
        }
    }

    Ok(ModInspectInventory {
        mod_id: mod_id.to_string(),
        mod_name,
        pack,
        models,
        textures,
        sounds,
        truncated,
    })
}

/// Decode a model from an installed custom pack (overlaying mod assets on top of
/// stock TF2 VPKs) or its stock TF2 counterpart when `use_stock` is true.
pub fn load_profile_mod_model(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    mod_id: &str,
    model_path: &str,
    use_stock: bool,
) -> Result<DecodedSourceModel, ModelMeshError> {
    if !is_valid_stock_model_path(model_path) {
        return Err(ModelMeshError("Invalid model path.".into()));
    }
    let stock = StockTf2Store::open(tf2_root);
    if use_stock {
        return decode_source_model(&stock, model_path);
    }
    let manifest = load_manifest(profiles_dir, profile_id)
        .map_err(|err| ModelMeshError(format!("Could not read profile: {}", err.message())))?;
    let (_, _, mod_source) = ModPackSource::open(profiles_dir, &manifest, mod_id)?;
    let overlay = OverlayAssetStore {
        mod_pack: &mod_source,
        stock: &stock,
    };
    decode_source_model(&overlay, model_path)
}

/// Decode one `.vtf` texture from an installed custom pack to RGBA.
pub fn load_profile_mod_texture(
    profiles_dir: &Path,
    profile_id: &str,
    mod_id: &str,
    texture_path: &str,
) -> Result<ModInspectTexture, ModelMeshError> {
    let norm = normalize_virtual_asset_path(texture_path);
    if !norm.starts_with("materials/") || !norm.ends_with(".vtf") || norm.contains("..") {
        return Err(ModelMeshError("Invalid texture path.".into()));
    }
    let manifest = load_manifest(profiles_dir, profile_id)
        .map_err(|err| ModelMeshError(format!("Could not read profile: {}", err.message())))?;
    let (_, _, mod_source) = ModPackSource::open(profiles_dir, &manifest, mod_id)?;
    let bytes = mod_source
        .read_member(&norm, MAX_VTF_BYTES)
        .ok_or_else(|| ModelMeshError(format!("Texture {norm} was not found in this pack.")))?;
    let decoded = decode_vtf_frame0_with_max_dimension(&bytes, MAX_TEXTURE_PREVIEW_DIM)
        .map_err(ModelMeshError)?;
    Ok(ModInspectTexture {
        path: norm,
        width: decoded.width,
        height: decoded.height,
        frames: decoded.frames,
        rgba_b64: encode_base64(&decoded.rgba),
    })
}

/// Read one sound clip (`.wav`, `.mp3`, or `.ogg`) from an installed custom pack for audition.
pub fn load_profile_mod_sound(
    profiles_dir: &Path,
    profile_id: &str,
    mod_id: &str,
    sound_path: &str,
) -> Result<ModInspectSound, ModelMeshError> {
    let norm = normalize_virtual_asset_path(sound_path);
    if !norm.starts_with("sound/") || norm.contains("..") {
        return Err(ModelMeshError("Invalid sound path.".into()));
    }
    let mime = if norm.ends_with(".wav") {
        "audio/wav"
    } else if norm.ends_with(".mp3") {
        "audio/mpeg"
    } else if norm.ends_with(".ogg") {
        "audio/ogg"
    } else {
        return Err(ModelMeshError("Unsupported sound format.".into()));
    };
    let manifest = load_manifest(profiles_dir, profile_id)
        .map_err(|err| ModelMeshError(format!("Could not read profile: {}", err.message())))?;
    let (_, _, mod_source) = ModPackSource::open(profiles_dir, &manifest, mod_id)?;
    let bytes = mod_source
        .read_member(&norm, MAX_SOUND_PREVIEW_BYTES)
        .ok_or_else(|| {
            ModelMeshError(format!(
                "Sound {norm} could not be read or exceeds the 8 MB preview limit."
            ))
        })?;
    let len = bytes.len();
    Ok(ModInspectSound {
        path: norm,
        mime: mime.to_string(),
        data_b64: encode_base64(&bytes),
        bytes: len,
    })
}

/// Helper kept crate-internal so `ProfileFile` stays referenced cleanly.
#[allow(dead_code)]
fn _assert_profile_file(_: &ProfileFile) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hash::{sha256_hex, write_atomic};
    use crate::mods::{ModRecord, ModSource};
    use crate::profile::{create_profile_record_to, exclusive_file_path, FileStorage, ProfileFile};
    use crate::vpk::write_vpk_v1;
    use tempfile::TempDir;

    fn synthetic_vtf() -> Vec<u8> {
        let mut out = vec![0u8; 80];
        out[0..4].copy_from_slice(b"VTF\0");
        out[4..8].copy_from_slice(&7u32.to_le_bytes());
        out[8..12].copy_from_slice(&2u32.to_le_bytes());
        out[12..16].copy_from_slice(&80u32.to_le_bytes());
        out[16..18].copy_from_slice(&2u16.to_le_bytes());
        out[18..20].copy_from_slice(&2u16.to_le_bytes());
        out[24..26].copy_from_slice(&1u16.to_le_bytes());
        out[52..56].copy_from_slice(&0i32.to_le_bytes()); // RGBA8888
        out[56] = 1;
        out[57..61].copy_from_slice(&(-1i32).to_le_bytes());
        out[63..65].copy_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&[255u8; 16]);
        out
    }

    #[test]
    fn inspects_vpk_mod_textures_and_sounds() {
        let temp = TempDir::new().unwrap();
        let profiles_dir = temp.path().join("profiles");
        let tf2_root = temp.path().join("tf2");
        std::fs::create_dir_all(tf2_root.join("tf")).unwrap();

        let empty_procs: [&str; 0] = [];
        let library =
            create_profile_record_to(&profiles_dir, &tf2_root, "Main", empty_procs).unwrap();
        let profile_id = library.profiles[0].id.clone();

        let vpk_bytes = write_vpk_v1(&BTreeMap::from([
            ("materials/custom/icon.vtf".to_string(), synthetic_vtf()),
            (
                "sound/ui/hitsound.wav".to_string(),
                b"RIFF....WAVE".to_vec(),
            ),
        ]));
        let rel = "tf/custom/demo-pack.vpk".to_string();
        let dest = exclusive_file_path(&profiles_dir, &profile_id, &rel);
        write_atomic(&dest, &vpk_bytes).unwrap();

        let mut manifest = load_manifest(&profiles_dir, &profile_id).unwrap();
        manifest.files.push(ProfileFile {
            path: rel,
            sha256: sha256_hex(&vpk_bytes),
            storage: FileStorage::Exclusive,
        });
        manifest.mods.push(ModRecord {
            id: "demo-pack".into(),
            name: "Demo Pack".into(),
            source: ModSource::Local,
            pack: "demo-pack.vpk".into(),
            files: 1,
            bytes: vpk_bytes.len() as u64,
            installed_at: "2026-01-01T00:00:00Z".into(),
            inactive_pack: None,
        });
        let manifest_path = profiles_dir.join(&profile_id).join("manifest.json");
        let manifest_json = serde_json::to_vec_pretty(&manifest).unwrap();
        write_atomic(&manifest_path, &manifest_json).unwrap();

        let inv = inspect_profile_mod(&profiles_dir, &tf2_root, &profile_id, "demo-pack").unwrap();
        assert_eq!(inv.mod_name, "Demo Pack");
        assert_eq!(inv.textures.len(), 1);
        assert_eq!(inv.textures[0].path, "materials/custom/icon.vtf");
        assert_eq!(inv.sounds.len(), 1);
        assert_eq!(inv.sounds[0].path, "sound/ui/hitsound.wav");

        let tex = load_profile_mod_texture(
            &profiles_dir,
            &profile_id,
            "demo-pack",
            "materials/custom/icon.vtf",
        )
        .unwrap();
        assert_eq!((tex.width, tex.height), (2, 2));
        assert!(!tex.rgba_b64.is_empty());

        let snd = load_profile_mod_sound(
            &profiles_dir,
            &profile_id,
            "demo-pack",
            "sound/ui/hitsound.wav",
        )
        .unwrap();
        assert_eq!(snd.mime, "audio/wav");
        assert_eq!(snd.bytes, 12);
    }
}

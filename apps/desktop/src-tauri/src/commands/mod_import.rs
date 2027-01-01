//! Native-owned, single-use mod import reviews. No profile or live writes before confirmation.
use std::path::{Path, PathBuf};

use execs_core::mod_import::{ModImportChoice, ModImportReadme, PreparedModImport};
use execs_core::mods::{ModBatchBudget, ModSource, MAX_MOD_BYTES};
use execs_core::ProfileDetail;
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

use super::shared::{
    active_profile_id, blocking, confirmed_root, data_dir, with_profile, ActiveContext,
};
use crate::downloads::{gamebanana_key, DownloadSlot, Downloads, RunningDownload};
use crate::error::CommandError;
use crate::gamebanana::{FileUse, GameBananaSection};
use crate::{gamebanana, WriteGate};

#[derive(Default)]
pub struct PendingModImport(tokio::sync::Mutex<Option<(String, PendingImport)>>);

struct PendingImport {
    context: ActiveContext,
    revision: String,
    inputs: Vec<ImportInput>,
    source: ModSource,
    /// The GameBanana file a review was downloaded from, so a HUD found in it
    /// can be fetched again for the HUD installer.
    remote: Option<RemoteFile>,
}

struct RemoteFile {
    section: GameBananaSection,
    id: u64,
    file_id: u64,
    title: String,
}

impl RemoteFile {
    fn key(&self) -> String {
        gamebanana_key(gamebanana::section_key(self.section), self.id, self.file_id)
    }
}

struct ImportInput {
    local: Option<(PathBuf, bool)>,
    prepared: PreparedModImport,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModImportReview {
    token: String,
    choices: Vec<ModImportChoice>,
    readmes: Vec<ModImportReadme>,
}

fn revision(profile_id: &str) -> Result<String, CommandError> {
    let manifest = execs_core::profile::load_manifest(&execs_core::profiles_dir(), profile_id)?;
    let bytes = serde_json::to_vec(&manifest).map_err(|e| CommandError::unknown(e.to_string()))?;
    Ok(execs_core::hash::sha256_hex(&bytes))
}

fn read_local(path: &Path, folder: bool) -> Result<PreparedModImport, CommandError> {
    if folder {
        return Ok(PreparedModImport::from_folder(path)?);
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if name.to_ascii_lowercase().ends_with(".vpk") {
        return Ok(PreparedModImport::from_vpk_file(path)?);
    }
    Ok(PreparedModImport::from_archive_file(path)?)
}

fn response(token: String, pending: &PendingImport) -> Result<ModImportReview, CommandError> {
    let mut choices = Vec::new();
    let mut readmes = Vec::new();
    let mut total_bytes = 0u64;
    let mut total_files = 0usize;
    for (index, input) in pending.inputs.iter().enumerate() {
        for choice in &input.prepared.choices {
            total_bytes = total_bytes.saturating_add(choice.bytes);
            total_files = total_files.saturating_add(choice.files);
            if total_bytes > MAX_MOD_BYTES || total_files > 20_000 || choices.len() >= 256 {
                return Err(CommandError::unknown(
                    "The selected archives exceed the mod import limits. Choose fewer files.",
                ));
            }
            let mut choice = choice.clone();
            choice.id = format!("{index}:{}", choice.id);
            choices.push(choice);
        }
        readmes.extend(
            input
                .prepared
                .readmes
                .iter()
                .take(8usize.saturating_sub(readmes.len()))
                .cloned()
                .map(|mut readme| {
                    if pending.inputs.len() > 1 {
                        readme.path = format!("Selection {} / {}", index + 1, readme.path);
                    }
                    readme
                }),
        );
    }
    Ok(ModImportReview {
        token,
        choices,
        readmes,
    })
}

async fn prepare_local(
    pending: &PendingModImport,
    app: AppHandle,
    folder: bool,
) -> Result<Option<ModImportReview>, CommandError> {
    let mut slot = pending.0.lock().await;
    *slot = None;
    let (context, baseline) = with_profile(|root, id| {
        execs_core::refuse_if_running()?;
        Ok((ActiveContext::capture(&root, &id), revision(&id)?))
    })
    .await?;
    let paths = tauri::async_runtime::spawn_blocking(move || {
        if folder {
            app.dialog()
                .file()
                .set_title("Add a mod folder")
                .blocking_pick_folder()
                .map(|p| vec![p])
        } else {
            app.dialog()
                .file()
                .set_title("Add mods (.vpk, .zip, .7z or .rar)")
                .add_filter("Mods", &["vpk", "zip", "7z", "rar"])
                .blocking_pick_files()
        }
    })
    .await
    .map_err(|e| CommandError::unknown(e.to_string()))?;
    let Some(paths) = paths else { return Ok(None) };
    let paths = paths
        .into_iter()
        .map(|p| p.into_path())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| CommandError::unknown(e.to_string()))?;
    if paths.is_empty() {
        return Ok(None);
    }
    let prepared = blocking(move || {
        let mut pending = PendingImport {
            context,
            revision: baseline,
            inputs: Vec::new(),
            source: ModSource::Local,
            remote: None,
        };
        for path in paths {
            let prepared = read_local(&path, folder)?;
            pending.inputs.push(ImportInput {
                local: Some((path, folder)),
                prepared,
            });
            // Bound the aggregate immediately, before reading another source.
            response(String::new(), &pending)?;
        }
        Ok(pending)
    })
    .await?;
    let token = execs_core::hash::random_token();
    let review = response(token.clone(), &prepared)?;
    *slot = Some((token, prepared));
    Ok(Some(review))
}

#[tauri::command]
pub async fn prepare_import_mod_archive(
    pending: tauri::State<'_, PendingModImport>,
    app: AppHandle,
) -> Result<Option<ModImportReview>, CommandError> {
    prepare_local(&pending, app, false).await
}

#[tauri::command]
pub async fn prepare_import_mod_folder(
    pending: tauri::State<'_, PendingModImport>,
    app: AppHandle,
) -> Result<Option<ModImportReview>, CommandError> {
    prepare_local(&pending, app, true).await
}

/// Download a mod and review it. The profile is not locked meanwhile: other
/// changes may be saved, so the revision the review is bound to is read after
/// the download, once the same profile is confirmed to be active still.
#[tauri::command]
pub async fn prepare_gamebanana_mod(
    app: AppHandle,
    pending: tauri::State<'_, PendingModImport>,
    downloads: tauri::State<'_, Downloads>,
    id: u64,
    file_id: u64,
    section: Option<String>,
) -> Result<ModImportReview, CommandError> {
    let section = GameBananaSection::parse(section.as_deref())?;
    let key = gamebanana_key(gamebanana::section_key(section), id, file_id);
    let slot = downloads.gamebanana.clone();
    let job = slot.start(key.clone()).await?;
    *pending.0.lock().await = None;
    let prepared = with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let context = ActiveContext::capture(&root, &profile_id);
        let profile = gamebanana::submission_profile(section, id)?;
        profile.require_pack()?;
        let pick = gamebanana::download_file_in(section, id, file_id, FileUse::Pack)?;
        let emit = |stage, downloaded_bytes, total_bytes| {
            let _ = app.emit(
                gamebanana::INSTALL_PROGRESS_EVENT,
                gamebanana::GameBananaInstallProgress {
                    section: gamebanana::section_key(section),
                    id,
                    file_id,
                    stage,
                    downloaded_bytes,
                    total_bytes,
                },
            );
        };
        let bytes = fetch_pick(&slot, &job, &pick, emit)?;
        let size = bytes.len() as u64;
        emit("extracting", size, Some(size));
        let prepared = if gamebanana::is_bare_vpk(&pick.file_name, &bytes) {
            PreparedModImport::from_vpk(&format!("{}.vpk", profile.name), bytes)
        } else {
            PreparedModImport::from_archive(&profile.name, &bytes)
        };
        let mut prepared = prepared.inspect_err(|_| slot.discard())?;
        prepared.name_single_choice(&profile.name);
        let root = confirmed_root()?;
        context.ensure_current(&root, &active_profile_id(&root)?)?;
        execs_core::refuse_if_running().map_err(|err| slot.explain_kept(&key, err.into()))?;
        Ok(PendingImport {
            context,
            revision: revision(&profile_id)?,
            inputs: vec![ImportInput {
                local: None,
                prepared,
            }],
            source: ModSource::Gamebanana {
                id: profile.id,
                url: profile.url,
            },
            remote: Some(RemoteFile {
                section,
                id,
                file_id,
                title: profile.name,
            }),
        })
    })
    .await?;
    let token = execs_core::hash::random_token();
    let review = response(token.clone(), &prepared)?;
    open_review(&mut *pending.0.lock().await, token, prepared)?;
    Ok(review)
}

/// Another import may have been opened while this one downloaded. Its review
/// stays; the finished download waits.
fn open_review<T>(
    slot: &mut Option<(String, T)>,
    token: String,
    prepared: T,
) -> Result<(), CommandError> {
    if slot.is_some() {
        return Err(CommandError::new(
            "DownloadKept",
            "The download is ready. Finish the other import, then install this one again.",
        ));
    }
    *slot = Some((token, prepared));
    Ok(())
}

/// The chosen GameBanana file, reporting `downloading` until it is complete.
pub(super) fn fetch_pick(
    slot: &DownloadSlot,
    job: &RunningDownload,
    pick: &gamebanana::DownloadPick,
    emit: impl Fn(&'static str, u64, Option<u64>),
) -> Result<Vec<u8>, CommandError> {
    slot.fetch(job, &data_dir()?, pick.size_bytes, |path, cancel| {
        emit("downloading", 0, pick.size_bytes);
        gamebanana::download_pick_to_file(
            pick,
            path,
            gamebanana::MOD_MAX_BYTES,
            Some(cancel),
            |progress| {
                emit(
                    "downloading",
                    progress.downloaded,
                    progress.total.or(pick.size_bytes),
                );
            },
        )
    })
}

fn take_review<T>(slot: &mut Option<(String, T)>, token: &str) -> Result<T, CommandError> {
    if slot.as_ref().is_none_or(|(stored, _)| stored != token) {
        return Err(CommandError::new(
            "ImportReviewExpired",
            "Choose the mod again to review its files.",
        ));
    }
    Ok(slot.take().expect("checked review").1)
}

fn cancel_review<T>(slot: &mut Option<(String, T)>, token: &str) {
    if slot.as_ref().is_some_and(|(stored, _)| stored == token) {
        *slot = None;
    }
}

fn ensure_review_current(
    prepared: &PendingImport,
    root: &Path,
    id: &str,
    current_revision: &str,
) -> Result<(), CommandError> {
    prepared.context.ensure_current(root, id)?;
    if prepared.revision != current_revision {
        return Err(CommandError::new(
            "ImportReviewExpired",
            "The profile changed after review. Choose the mod again.",
        ));
    }
    Ok(())
}

fn selected_packs(
    pending: PendingImport,
    ids: &[String],
) -> Result<Vec<(String, execs_core::mods::ModContent)>, CommandError> {
    let allowed = response(String::new(), &pending)?.choices;
    let unique: std::collections::BTreeSet<_> = ids.iter().collect();
    if ids.is_empty()
        || unique.len() != ids.len()
        || ids.iter().any(|id| {
            !allowed
                .iter()
                .any(|choice| &choice.id == id && choice.disabled_reason.is_none())
        })
    {
        return Err(CommandError::unknown(
            "Select one or more available choices, each only once.",
        ));
    }
    let mut packs = Vec::new();
    let mut budget = ModBatchBudget::default();
    for (index, input) in pending.inputs.into_iter().enumerate() {
        let mut prepared = input.prepared;
        // Re-read every local source, including unselected choices, before installing anything.
        if let Some((path, folder)) = &input.local {
            let reviewed = std::mem::take(&mut prepared.fingerprint);
            // A mod can be a gigabyte, so never hold two copies.
            drop(prepared);
            prepared = read_local(path, *folder)?;
            ensure_reviewed(&prepared.fingerprint, &reviewed)?;
        }
        let prefix = format!("{index}:");
        let selected: Vec<_> = ids
            .iter()
            .filter_map(|id| id.strip_prefix(&prefix).map(str::to_string))
            .collect();
        if selected.is_empty() {
            continue;
        }
        for pack in prepared.select(&selected)? {
            budget.add(&pack.1)?;
            packs.push(pack);
        }
    }
    Ok(packs)
}

#[tauri::command]
pub async fn confirm_mod_import(
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingModImport>,
    downloads: tauri::State<'_, Downloads>,
    token: String,
    choices: Vec<String>,
) -> Result<ProfileDetail, CommandError> {
    let prepared = take_review(&mut *pending.0.lock().await, &token)?;
    let key = prepared.remote.as_ref().map(RemoteFile::key);
    let result = install_reviewed(&gate, prepared, choices).await;
    super::shared::logged(
        "Installed mod packs",
        settle(&downloads.gamebanana, key, result),
    )
}

fn settle<T>(
    slot: &DownloadSlot,
    key: Option<String>,
    result: Result<T, CommandError>,
) -> Result<T, CommandError> {
    match key {
        Some(key) => slot.settle(&key, result),
        None => result,
    }
}

async fn install_reviewed(
    gate: &WriteGate,
    prepared: PendingImport,
    choices: Vec<String>,
) -> Result<ProfileDetail, CommandError> {
    let _guard = gate.lock_for_write().await?;
    with_profile(move |root, id| {
        execs_core::refuse_if_running()?;
        ensure_review_current(&prepared, &root, &id, &revision(&id)?)?;
        let source = prepared.source.clone();
        let packs = selected_packs(prepared, &choices)?;
        Ok(execs_core::mods::install_mods(&root, &id, packs, source)?)
    })
    .await
}

/// Install a reviewed choice that is a HUD as the profile's HUD. The source is
/// read again by the HUD importer, so the result matches Import HUD exactly: a
/// picked archive or folder from disk (unchanged since review), a GameBanana
/// file from the kept download, or a new one when that is gone. A source holding more than one HUD
/// gets the importer's own guidance.
#[tauri::command]
pub async fn confirm_mod_import_as_hud(
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingModImport>,
    downloads: tauri::State<'_, Downloads>,
    token: String,
    choice: String,
) -> Result<ProfileDetail, CommandError> {
    let prepared = take_review(&mut *pending.0.lock().await, &token)?;
    let slot = downloads.gamebanana.clone();
    let key = prepared.remote.as_ref().map(RemoteFile::key);
    let job = match &key {
        Some(key) if !slot.has_kept(key) => Some(slot.start(key.clone()).await?),
        _ => None,
    };
    let from = slot.clone();
    let (prepared, name, tree) = blocking(move || {
        let (name, tree) = hud_from_review(&prepared, &choice, &from, job.as_ref())?;
        Ok((prepared, name, tree))
    })
    .await?;
    let result = install_reviewed_hud(&gate, prepared, name, tree).await;
    super::shared::logged(
        "Installed a HUD from a mod review",
        settle(&slot, key, result),
    )
}

async fn install_reviewed_hud(
    gate: &WriteGate,
    prepared: PendingImport,
    name: String,
    tree: execs_core::HudTree,
) -> Result<ProfileDetail, CommandError> {
    let _guard = gate.lock_for_write().await?;
    with_profile(move |root, id| {
        execs_core::refuse_if_running()?;
        ensure_review_current(&prepared, &root, &id, &revision(&id)?)?;
        super::hud::install_local_hud(&root, &id, &name, tree)
    })
    .await
}

fn hud_from_review(
    pending: &PendingImport,
    choice: &str,
    slot: &DownloadSlot,
    job: Option<&RunningDownload>,
) -> Result<(String, execs_core::HudTree), CommandError> {
    let reviewed = response(String::new(), pending)?
        .choices
        .into_iter()
        .find(|reviewed| reviewed.id == choice)
        .ok_or_else(|| CommandError::unknown("That mod choice is no longer available."))?;
    match reviewed.hud.as_deref() {
        Some("folder") => {}
        Some(_) => {
            return Err(CommandError::unknown(
                "Extract this HUD VPK, then choose its extracted folder in HUD → Import HUD.",
            ))
        }
        None => return Err(CommandError::unknown("That choice is not a HUD.")),
    }
    let index: usize = choice
        .split_once(':')
        .and_then(|(index, _)| index.parse().ok())
        .ok_or_else(|| CommandError::unknown("That mod choice is no longer available."))?;
    let input = pending
        .inputs
        .get(index)
        .ok_or_else(|| CommandError::unknown("That mod choice is no longer available."))?;
    let reviewed = &input.prepared.fingerprint;
    if let Some((path, folder)) = &input.local {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let extracted = if *folder {
            ensure_reviewed(&read_local(path, true)?.fingerprint, reviewed)?;
            execs_core::hud_tree_from_dir(path).map_err(super::hud::hud_input_error)?
        } else {
            let limit = crate::hud_fetch::HUD_ZIP_MAX_BYTES;
            let bytes = super::shared::read_bounded_file(
                path,
                limit,
                super::shared::archive_too_large(limit),
            )?;
            extract_reviewed_hud(&bytes, reviewed)?
        };
        return Ok((name, extracted.tree));
    }
    let remote = pending
        .remote
        .as_ref()
        .ok_or_else(|| CommandError::unknown("That mod choice is no longer available."))?;
    let pick =
        gamebanana::download_file_in(remote.section, remote.id, remote.file_id, FileUse::Hud)?;
    let bytes = match job {
        Some(job) => fetch_pick(slot, job, &pick, |_, _, _| {})?,
        None => slot
            .kept(&remote.key(), pick.size_bytes)
            .ok_or_else(|| ensure_reviewed("", reviewed).unwrap_err())?,
    };
    let extracted = extract_reviewed_hud(&bytes, reviewed)?;
    Ok((remote.title.clone(), extracted.tree))
}

/// Unpack the same bytes that were checked against the review.
fn extract_reviewed_hud(
    bytes: &[u8],
    reviewed: &str,
) -> Result<execs_core::hud::ExtractedHud, CommandError> {
    ensure_reviewed(&execs_core::hash::sha256_hex(bytes), reviewed)?;
    execs_core::extract_hud_archive(bytes).map_err(super::hud::hud_input_error)
}

fn ensure_reviewed(current: &str, reviewed: &str) -> Result<(), CommandError> {
    if current != reviewed {
        return Err(CommandError::new(
            "ImportSourceChanged",
            "The mod files changed after review. Choose them again.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn cancel_mod_import(
    pending: tauri::State<'_, PendingModImport>,
    token: String,
) -> Result<(), CommandError> {
    cancel_review(&mut *pending.0.lock().await, &token);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "execs-mod-review-{}",
                execs_core::hash::random_token()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn vpk(value: u8) -> Vec<u8> {
        execs_core::vpk::write_vpk_v2(&BTreeMap::from([(
            "materials/a.vmt".into(),
            vec![value; 4],
        )]))
    }
    fn pending(path: &Path, folder: bool) -> PendingImport {
        PendingImport {
            context: ActiveContext::capture(Path::new("fixture-root"), "profile-a"),
            revision: "revision-a".into(),
            inputs: vec![ImportInput {
                local: Some((path.into(), folder)),
                prepared: read_local(path, folder).unwrap(),
            }],
            source: ModSource::Local,
            remote: None,
        }
    }
    #[test]
    fn approval_and_cancel_are_single_use_and_never_touch_source_bytes() {
        let fixture = Fixture::new();
        let path = fixture.0.join("pack.vpk");
        let original = vpk(1);
        fs::write(&path, &original).unwrap();
        let mut slot = Some(("review-a".into(), pending(&path, false)));
        assert!(take_review(&mut slot, "forged").is_err());
        cancel_review(&mut slot, "old-review");
        assert!(slot.is_some());
        cancel_review(&mut slot, "review-a");
        assert!(take_review(&mut slot, "review-a").is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
        let mut slot = Some(("review-b".into(), pending(&path, false)));
        let prepared = take_review(&mut slot, "review-b").unwrap();
        assert!(take_review(&mut slot, "review-b").is_err());
        let packs = selected_packs(prepared, &["0:0".into()]).unwrap();
        assert_eq!(packs[0].1, execs_core::mods::ModContent::Vpk(original));
    }

    #[test]
    fn a_finished_download_never_replaces_a_review_opened_meanwhile() {
        let mut slot = Some(("local".to_string(), 1));
        let error = open_review(&mut slot, "downloaded".into(), 2).unwrap_err();
        assert_eq!(error.code, "DownloadKept");
        assert_eq!(take_review(&mut slot, "local").unwrap(), 1);
        open_review(&mut slot, "downloaded".into(), 2).unwrap();
        assert_eq!(take_review(&mut slot, "downloaded").unwrap(), 2);
    }

    #[test]
    fn equal_length_source_replacement_refuses_exact_byte_review() {
        let fixture = Fixture::new();
        let path = fixture.0.join("pack.vpk");
        fs::write(&path, vpk(1)).unwrap();
        let prepared = pending(&path, false);
        assert_eq!(vpk(1).len(), vpk(2).len());
        fs::write(&path, vpk(2)).unwrap();
        let error = selected_packs(prepared, &["0:0".into()]).unwrap_err();
        assert_eq!(error.code, "ImportSourceChanged");
    }

    #[test]
    fn a_hud_archive_that_differs_from_the_review_is_not_unpacked() {
        let reviewed = execs_core::hash::sha256_hex(b"reviewed archive");
        let error = extract_reviewed_hud(b"replaced archive", &reviewed).unwrap_err();
        assert_eq!(error.code, "ImportSourceChanged");
        // The reviewed bytes get past the check and fail only as an archive.
        let error = extract_reviewed_hud(b"reviewed archive", &reviewed).unwrap_err();
        assert_ne!(error.code, "ImportSourceChanged");
    }

    #[test]
    fn folder_membership_and_unselected_source_changes_invalidate_the_whole_review() {
        let fixture = Fixture::new();
        fs::create_dir_all(fixture.0.join("red/materials")).unwrap();
        fs::create_dir_all(fixture.0.join("blue/materials")).unwrap();
        fs::write(fixture.0.join("red/materials/a.vmt"), "red").unwrap();
        fs::write(fixture.0.join("blue/materials/a.vmt"), "blue").unwrap();
        let prepared = pending(&fixture.0, true);
        // Select blue, but change the unselected red option.
        fs::write(fixture.0.join("red/materials/extra.vmt"), "new").unwrap();
        assert_eq!(
            selected_packs(prepared, &["0:0".into()]).unwrap_err().code,
            "ImportSourceChanged"
        );
        let prepared = pending(&fixture.0, true);
        fs::remove_file(fixture.0.join("red/materials/extra.vmt")).unwrap();
        assert_eq!(
            selected_packs(prepared, &["0:0".into()]).unwrap_err().code,
            "ImportSourceChanged"
        );
    }

    #[test]
    fn root_profile_revision_and_forged_selection_are_rechecked() {
        let fixture = Fixture::new();
        let path = fixture.0.join("pack.vpk");
        fs::write(&path, vpk(1)).unwrap();
        let prepared = pending(&path, false);
        assert!(ensure_review_current(
            &prepared,
            Path::new("fixture-root"),
            "profile-a",
            "revision-a"
        )
        .is_ok());
        assert_eq!(
            ensure_review_current(
                &prepared,
                Path::new("other-root"),
                "profile-a",
                "revision-a"
            )
            .unwrap_err()
            .code,
            "RootChanged"
        );
        assert_eq!(
            ensure_review_current(
                &prepared,
                Path::new("fixture-root"),
                "profile-b",
                "revision-a"
            )
            .unwrap_err()
            .code,
            "ProfileChanged"
        );
        assert_eq!(
            ensure_review_current(
                &prepared,
                Path::new("fixture-root"),
                "profile-a",
                "revision-b"
            )
            .unwrap_err()
            .code,
            "ImportReviewExpired"
        );
        for ids in [
            vec![],
            vec!["0:0".into(), "0:0".into()],
            vec!["1:0".into()],
            vec!["0:99".into()],
        ] {
            assert!(selected_packs(pending(&path, false), &ids).is_err());
        }
    }

    #[test]
    fn aggregate_review_limits_apply_across_separate_sources() {
        let fixture = Fixture::new();
        let path = fixture.0.join("pack.vpk");
        fs::write(&path, vpk(1)).unwrap();
        let mut prepared = pending(&path, false);
        prepared.inputs[0].prepared.choices[0].bytes = MAX_MOD_BYTES;
        prepared.inputs.push(ImportInput {
            local: None,
            prepared: PreparedModImport::from_vpk("second.vpk", vpk(2)).unwrap(),
        });
        assert!(response("review".into(), &prepared).is_err());
    }
}

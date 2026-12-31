/**
 * The `?preview=` adapter: the same command surface as `bridge.ts`, backed by
 * fixtures instead of Tauri IPC.
 *
 * This module is only ever reached through the `import.meta.env.DEV`-guarded
 * dynamic import in `api.ts`, so none of these fixtures ship in a production
 * bundle. Nothing here may import `@tauri-apps/*`.
 */
import soundMods from "../../src-tauri/data/deadlock-sounds.json";
import hitSoundMods from "../../src-tauri/data/tf2-sounds.json";
import type { Api } from "./api";
import { ensureAutoexecExecLine, MANAGED_EXEC_COMMENT } from "./binds-ui";
import {
  type AbsorbDelta,
  BridgeError,
  type ComfigMove,
  type ComfigState,
  type DeadlockArchiveVpkEntry,
  type DeadlockBindsConfig,
  type DeadlockCfgFile,
  type DeadlockConfigImportReview,
  type DeadlockCrosshairConfig,
  type DeadlockExternalManagerKind,
  type DeadlockGameInfoCheck,
  type DeadlockGameinfo,
  type DeadlockGameplayConfig,
  type DeadlockHitsoundAssetInfo,
  type DeadlockHitsoundConfig,
  type DeadlockHitsoundSlot,
  type DeadlockHitsoundSource,
  type DeadlockHpBarConfig,
  type DeadlockInstall,
  type DeadlockLibrary,
  type DeadlockModConflict,
  type DeadlockModInstallOutcome,
  type DeadlockModView,
  type DeadlockPerfConfig,
  type DeadlockPerfOverrides,
  type DeadlockPerfStatus,
  type DeadlockProfileDetail,
  type DeadlockProfileSummary,
  type DeadlockSetupImportProgress,
  type DeadlockSetupImportResult,
  type DeadlockSetupImportReview,
  type DeadlockSetupImportSelection,
  type DeadlockSoundMod,
  type DetectedDeadlockManager,
  type FilesSource,
  type GameBananaDownloadVariant,
  type GameBananaFileUse,
  type GameBananaInstallProgress,
  type GameBananaMod,
  type GameBananaSection,
  type GameBananaSort,
  type HitSoundMod,
  type HitsoundPick,
  type HitsoundRecord,
  type HitsoundSlotChange,
  type HudBackup,
  type HudInstallProgress,
  type HudPreview,
  type HudRecord,
  type HudUiState,
  type ModRecord,
  type OfficialAddon,
  openEmbeddedPage,
  openExternal,
  type PreloaderStatusPayload,
  type ProfileDetail,
  type ProfileLibrary,
  type ReplacedHud,
  type SceneState,
  type SettingsCopyScope,
  type SwitchProgress,
  type Tf2Install,
  type TidyReport,
} from "./bridge";
import { PREVIEW_COMFIG_STATE } from "./comfig-ui";
import { previewCrosshairRecord } from "./crosshair-ui";
import {
  cloneDeadlockBindsConfig,
  countManagedDeadlockBinds,
  emptyDeadlockBindsConfig,
} from "./deadlock-binds-ui";
import {
  cloneDeadlockCrosshairConfig,
  stockDeadlockCrosshairConfig,
} from "./deadlock-crosshair-ui";
import {
  cloneDeadlockGameplayConfig,
  countManagedGameplayFields,
  emptyDeadlockGameplayConfig,
} from "./deadlock-gameplay-ui";
import { cloneHpBarConfig, stockHpBarConfig } from "./deadlock-hpbars-ui";
import {
  buildPreviewHitsoundWav,
  buildPreviewHitsoundWaveform,
  cloneHitsoundConfig,
  customHitsoundCount,
  emptyHitsoundConfig,
  hitsoundSourceKey,
} from "./deadlock-sounds-ui";
import { validateDeadlockCfgPath } from "./deadlock-ui";
import { isNewCfgPath } from "./files-create";
import { editorPathFits, editorTextBytes } from "./files-limits";
import type { GameId } from "./game";
import { CROSSHAIR_FILES, defaultGameplay, managedCfgScopeOf, parseCvarMap } from "./gameplay-ui";
import { PREVIEW_HUD_BROWSER_CATALOG, PREVIEW_HUD_BROWSER_STATS } from "./hud-browser-preview";
import {
  emptyHudState,
  hudIdFromName,
  PREVIEW_HUD_CATALOG,
  PREVIEW_HUD_SCHEMA,
  previewInstalledState,
  previewUnfitHudSchema,
  schemaSupportedIds,
} from "./hud-ui";
import { createInventorySimulation } from "./inventory-simulation";
import { recommendedLaunchOptions } from "./launch-ui";
import {
  emptyAbsorbDelta,
  emptyLibrary,
  previewPackDelta,
  previewSavedLibrary,
  previewSavedProfile,
  profileNameProblem,
  SWITCH_STEPS,
} from "./library-ui";
import {
  PREVIEW_GAMEBANANA_CATEGORIES,
  PREVIEW_GAMEBANANA_RECORDS,
  PREVIEW_GAMEBANANA_SOUND_CATEGORIES,
  PREVIEW_GAMEBANANA_SOUND_RECORDS,
  PREVIEW_MODS_CATALOG,
  PREVIEW_MODS_STATUS,
  PREVIEW_PARTICLE_SOURCES,
  PREVIEW_PROFILE_MODS,
} from "./mods-ui";
import { CFG_FILES } from "./pack-checks";
import {
  PREVIEW_DEADLOCK_MISSING_ROOT,
  PREVIEW_MISSING_ROOT,
  type PreviewState,
  previewConfirmed,
  previewDeadlockConfirmed,
  previewDeadlockInstalls,
  previewDeadlockLocked,
  previewFirstRunKind,
  previewFirstRunReasons,
  previewGame,
  previewInstalls,
  previewLibrary,
  previewLocked,
  previewUpdate,
  previewVanillaLayer,
} from "./preview";
import { previewCasual } from "./preview-casual";
import {
  conflictsAmong,
  previewDeadlockHero,
  previewDeadlockPlace,
  previewDeadlockPortrait,
  previewDeadlockScene,
  readExportedDeadlock,
} from "./preview-deadlock-scene";
import {
  exportedListing,
  previewSceneFor,
  previewSceneState,
  readExportedFont,
  readExportedListing,
  readExportedPack,
  readExportedPictures,
  readExportedScene,
  sceneModRecord,
} from "./preview-scene";
import type { RestorePoint } from "./restore-points-ui";
import { CROSSHAIR_SHEET, SCENE_CLASSES } from "./scene-ui";
import { hitSoundEntries } from "./sound-library";
import { previewViewmodelRecord } from "./viewmodel-ui";

/** A tidy-up like the one on a machine that used 0.1.x and 0.2.0. */
const PREVIEW_TIDY_REPORT: TidyReport = {
  soundCachesRemoved: Array.from({ length: 30 }, (_, index) => `pack${index}.vpk.sound.cache`),
  hudBackupsDeleted: ["rayshud"],
  hudBackupsMoved: ["toonhud", "budhud", "m0rehud", "flawhud", "hypnotize", "7hud"],
  hudBackupsKept: 1,
  valveCfgsDropped: [{ profile: "Default", count: 23 }],
  valveCfgsMissing: 23,
  managedFilesUpgraded: [
    { profile: "Low", kind: "preloadHook" },
    { profile: "Low", kind: "cheatTracers" },
    { profile: "wacky tf2", kind: "cheatTracers" },
  ],
  downloadsRemoved: ["mods-v1.7.1.zip", "Retired crosshair, studio and sound catalog caches"],
  freedBytes: 98 * 1024 * 1024,
  movedBytes: 169 * 1024 * 1024,
  skipped: [],
};

/** Preview-only simulation of GameBanana's global server order. Production
 * records are already ordered and must never pass through this helper. */
function previewGameBananaOrder(records: GameBananaMod[], sort: GameBananaSort): GameBananaMod[] {
  const value = (record: GameBananaMod): number | null => {
    switch (sort) {
      case "downloads":
        return record.downloads;
      case "likes":
        return record.likes;
      case "views":
        return record.views;
      case "updated":
        return record.updatedAt;
      case "new":
        return record.addedAt;
    }
  };
  return records
    .map((record, index) => ({ record, index, value: value(record) ?? null }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) return a.index - b.index;
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      return b.value - a.value || a.index - b.index;
    })
    .map(({ record }) => record);
}

/** The keys TF2 binds in a new `config.cfg`. */
const TF2_KEYS = `bind 0 slot10
bind 1 slot1
bind 2 slot2
bind 3 slot3
bind 4 slot4
bind 5 slot5
bind 6 slot6
bind 7 slot7
bind 8 slot8
bind 9 slot9
bind a +moveleft
bind b lastdisguise
bind c voice_menu_3
bind d +moveright
bind e "voicemenu 0 0"
bind f +inspect
bind g +taunt
bind h +use_action_slot_item
bind i showmapinfo
bind j cl_trigger_first_notification
bind k cl_decline_first_notification
bind l dropitem
bind m open_charinfo_direct
bind n open_charinfo_backpack
bind p say_party
bind q lastinv
bind r +reload
bind s +back
bind t "impulse 201"
bind u say_team
bind v +voicerecord
bind w +forward
bind x voice_menu_2
bind y say
bind z voice_menu_1
bind "\`" toggleconsole
bind "," changeclass
bind "." changeteam
bind "-" disguiseteam
bind space +jump
bind tab +showscores
bind escape cancelselect
bind ins +klook
bind end centerview
bind pgup +lookup
bind pgdn +lookdown
bind pause pause
bind alt +strafe
bind ctrl +duck
bind f2 show_quest_log
bind f5 screenshot
bind f6 save_replay
bind f7 abuse_report_queue
bind f10 "quit prompt"
bind f12 replay_togglereplaytips
bind mouse1 +attack
bind mouse2 +attack2
bind mouse3 +attack3
bind mwheelup invprev
bind mwheeldown invnext
`;

const PREVIEW_FILES: { path: string; text: string }[] = [
  {
    path: "tf/cfg/overrides/autoexec.cfg",
    text: "exec overrides/execs_binds // execs:managed\nexec overrides/execs_gameplay // execs:managed\nhost_writeconfig\n",
  },
  {
    path: "tf/cfg/overrides/danger.cfg",
    text: "unbindall\n",
  },
  {
    path: "tf/cfg/overrides/execs_binds.cfg",
    text: '// execs binds — managed, do not edit by hand\nbind w +forward\nbind s +back\nbind a +moveleft\nbind d +moveright\nbind space +jump\nbind ctrl +duck\nbind e "voicemenu 0 0"\nbind f +use\nbind v +voicerecord\nbind f1 "load_itempreset 0"\nbind f2 "load_itempreset 1"\n',
  },
  {
    path: "tf/cfg/overrides/execs_gameplay.cfg",
    text: "// execs gameplay — managed, do not edit by hand\nfov_desired 90\nviewmodel_fov 70\n",
  },
  {
    path: "tf/cfg/config.cfg",
    text: `${TF2_KEYS}fov_desired 90\n`,
  },
];

/** Non-cfg profile files, so the Comfig pane sees installed packages. */
const PREVIEW_PACKAGES = [
  "tf/custom/mastercomfig-base.vpk",
  "tf/custom/mastercomfig-addon-no-tutorial.vpk",
];

const BROWSED: Tf2Install = {
  path: "/home/user/.local/share/Steam/steamapps/common/Team Fortress 2",
};

const DEADLOCK_BROWSED: DeadlockInstall = {
  path: "/home/user/.local/share/Steam/steamapps/common/Deadlock",
  clientVersion: "6895",
};

const PREVIEW_DEADLOCK_CATEGORIES = [
  { id: 33295, name: "Skins" },
  { id: 31713, name: "HUD" },
  { id: 33154, name: "Model Replacement" },
  { id: 46154, name: "Quality of Life/Fixes" },
];

const PREVIEW_DEADLOCK_HUD_SUBCATEGORIES = [
  { id: 44745, name: "Character HUD" },
  { id: 49794, name: "Cursors" },
  { id: 44748, name: "Gameplay" },
  { id: 44746, name: "Items HUD" },
];

const PREVIEW_DEADLOCK_SOUND_CATEGORIES = [
  { id: 31001, name: "Abilities" },
  { id: 31002, name: "Weapons" },
  { id: 31003, name: "Killsounds" },
  { id: 31004, name: "Gameplay Events" },
  { id: 31005, name: "Sound Packs" },
  { id: 31006, name: "In-Game Music" },
  { id: 31007, name: "VOs" },
];

const PREVIEW_DEADLOCK_SOUND_RECORDS: GameBananaMod[] = [
  {
    id: 910_001,
    section: "sound",
    name: "Heavy Melee Impact Overhaul",
    author: "foundry_sfx",
    category: "Weapons",
    categoryId: 31002,
    subCategory: "Melee Sounds",
    route: "mod",
    likes: 342,
    views: 15_400,
    downloads: 6_720,
    addedAt: 1_760_600_000,
    updatedAt: 1_761_100_000,
    modifiedAt: 1_761_100_000,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/heavy_melee_overhaul.mp3",
    url: "https://gamebanana.com/sounds/910001",
    mature: false,
  },
  {
    id: 910_002,
    section: "sound",
    name: "Seven Storm Cloud Thunder Ultimate",
    author: "volt_mix",
    category: "Abilities",
    categoryId: 31001,
    subCategory: "Seven",
    route: "mod",
    likes: 488,
    views: 21_900,
    downloads: 9_850,
    addedAt: 1_760_500_000,
    updatedAt: 1_761_050_000,
    modifiedAt: 1_761_050_000,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/seven_storm_cloud_ult.mp3",
    url: "https://gamebanana.com/sounds/910002",
    mature: false,
  },
  {
    id: 910_003,
    section: "sound",
    name: "Crisp Parry Bell SFX",
    author: "riposte_audio",
    category: "Gameplay Events",
    categoryId: 31004,
    subCategory: null,
    route: "mod",
    likes: 271,
    views: 10_200,
    downloads: 4_410,
    addedAt: 1_760_200_000,
    updatedAt: 1_760_950_000,
    modifiedAt: 1_760_950_000,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/crisp_parry_bell.ogg",
    url: "https://gamebanana.com/sounds/910003",
    mature: false,
  },
  {
    id: 910_004,
    section: "sound",
    name: "Arcade Killsound Pack",
    author: "quarter_slot",
    category: "Killsounds",
    categoryId: 31003,
    subCategory: null,
    route: "mod",
    likes: 195,
    views: 7_900,
    downloads: 3_180,
    addedAt: 1_759_900_000,
    updatedAt: 1_760_700_000,
    modifiedAt: 1_760_700_000,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/arcade_killsound_pack.mp3",
    url: "https://gamebanana.com/sounds/910004",
    mature: false,
  },
];

const PREVIEW_DEADLOCK_RECORDS: GameBananaMod[] = [
  {
    id: 900_001,
    section: "mod",
    name: "HUD++",
    author: "HoppCX, jcStani",
    category: "HUD",
    categoryId: 31713,
    subCategory: "Gameplay",
    subCategoryId: 44748,
    route: "mod",
    likes: 410,
    views: 19_200,
    downloads: 8_400,
    addedAt: 1_760_000_000,
    updatedAt: 1_761_000_000,
    modifiedAt: 1_761_000_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900001",
    mature: false,
  },
  {
    id: 900_002,
    section: "mod",
    name: "Clean Minimap Icons",
    author: "lane_clarity",
    category: "HUD",
    categoryId: 31713,
    subCategory: "Gameplay",
    subCategoryId: 44748,
    route: "mod",
    likes: 285,
    views: 11_800,
    downloads: 5_100,
    addedAt: 1_759_500_000,
    updatedAt: 1_760_900_000,
    modifiedAt: 1_760_900_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900002",
    mature: false,
  },
  {
    id: 900_005,
    section: "mod",
    name: "Minimal Hero Portraits",
    author: "citadel_ui",
    category: "HUD",
    categoryId: 31713,
    subCategory: "Character HUD",
    subCategoryId: 44745,
    route: "mod",
    likes: 320,
    views: 15_400,
    downloads: 6_900,
    addedAt: 1_760_200_000,
    updatedAt: 1_761_150_000,
    modifiedAt: 1_761_150_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900005",
    mature: false,
  },
  {
    id: 900_006,
    section: "mod",
    name: "High-Clarity Shop Icons",
    author: "tier_four",
    category: "HUD",
    categoryId: 31713,
    subCategory: "Items HUD",
    subCategoryId: 44746,
    route: "mod",
    likes: 215,
    views: 9_800,
    downloads: 4_300,
    addedAt: 1_759_800_000,
    updatedAt: 1_760_850_000,
    modifiedAt: 1_760_850_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900006",
    mature: false,
  },
  {
    id: 900_007,
    section: "mod",
    name: "Sharp Tactical Cursor",
    author: "reticle_lab",
    category: "HUD",
    categoryId: 31713,
    subCategory: "Cursors",
    subCategoryId: 49794,
    route: "mod",
    likes: 118,
    views: 5_200,
    downloads: 1_950,
    addedAt: 1_759_200_000,
    updatedAt: 1_760_400_000,
    modifiedAt: 1_760_400_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900007",
    mature: false,
  },
  {
    id: 900_003,
    section: "mod",
    name: "Shadow Haze Skin",
    author: "occult_atelier",
    category: "Skins",
    categoryId: 33295,
    subCategory: "Haze",
    route: "mod",
    likes: 530,
    views: 24_600,
    downloads: 12_900,
    addedAt: 1_760_400_000,
    updatedAt: 1_761_200_000,
    modifiedAt: 1_761_200_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900003",
    mature: false,
  },
  {
    id: 900_004,
    section: "mod",
    name: "Classic Footsteps",
    author: "acoustik",
    category: "Quality of Life/Fixes",
    categoryId: 46154,
    subCategory: "SFX",
    route: "mod",
    likes: 164,
    views: 6_400,
    downloads: 2_310,
    addedAt: 1_755_000_000,
    updatedAt: 1_756_000_000,
    modifiedAt: 1_756_000_000,
    thumb: null,
    url: "https://gamebanana.com/mods/900004",
    mature: false,
  },
];

/** Preview listings are found by section too: sounds and mods share ids upstream. */
function previewGameBananaListing(id: number, section: GameBananaSection) {
  if (section === "sound") {
    return (
      PREVIEW_GAMEBANANA_SOUND_RECORDS.find((record) => record.id === id) ??
      PREVIEW_DEADLOCK_SOUND_RECORDS.find((record) => record.id === id)
    );
  }
  return (
    exportedListing(id) ??
    PREVIEW_GAMEBANANA_RECORDS.find((record) => record.id === id) ??
    PREVIEW_DEADLOCK_RECORDS.find((record) => record.id === id)
  );
}

function notInPreview(what: string): BridgeError {
  return new BridgeError(`${what} is not available in preview mode.`, "PreviewOnly");
}

const PREVIEW_DEADLOCK_STAGED_VPKS: DeadlockArchiveVpkEntry[] = [
  {
    archivePath: "color/ability_icons_color.vpk",
    title: "Ability Icons Color",
    bytes: 1_240_000,
    filesCount: 38,
    builtForClient: "6895",
  },
  {
    archivePath: "mono/ability_icons_mono.vpk",
    title: "Ability Icons Mono",
    bytes: 980_000,
    filesCount: 38,
  },
];

const previewGameinfo = `"GameInfo"
{
	game	"Deadlock"
	FileSystem
	{
		SearchPaths
		{
			Game	citadel/addons
			Game	citadel
			Game	core
		}
	}

	ConVars
	{
		"rate"
		{
			"min"		"98304"
			"default"	"786432"
			"max"		"1000000"
		}
	}
}
`;

const gameinfoOf = (state: DeadlockGameinfo["state"]): DeadlockGameinfo => ({
  state,
  changes: [],
  sure: true,
  checked: [],
  modsOff: false,
  replaced: false,
  updating: false,
});

const previewGameinfoUpdated: DeadlockGameinfo = {
  ...gameinfoOf("updated"),
  modsOff: true,
  replaced: true,
  changes: [
    { section: "ConVars", key: "fps_max_ui", yours: "120", game: "60", fits: true },
    { section: "ConVars", key: "r_farz", yours: "6000", game: null, fits: true },
    { section: "ConVars/rate", key: "min", yours: "200000", game: null, fits: false },
  ],
};

export function createPreviewApi(state: PreviewState): Api {
  let activeGame: GameId = previewGame(state);
  let appPreferences = { checkForUpdatesOnStartup: true, motion: "system" as "system" | "reduce" };
  let deadlockInstalls: DeadlockInstall[] = previewDeadlockInstalls(state);
  let deadlockConfirmed: DeadlockInstall | null = previewDeadlockConfirmed(state);
  const deadlockLivePgiVersion: string | null = "0x8a4f2c91";
  let deadlockLiveIsCustom = state === "deadlock-gameinfo-mismatch";
  let deadlockSteamLaunchOptions: string | null = "-console";
  let deadlockProfiles: {
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    gameinfoMode: "stock_managed" | "custom";
    gameinfoPgi: string | null;
    gameinfo: DeadlockGameinfo;
    addonsEnabled: boolean;
    launchOptions: string;
    mods: DeadlockModView[];
    cfgFiles: DeadlockCfgFile[];
    performance: DeadlockPerfConfig;
    hitsounds: DeadlockHitsoundConfig;
    hpBars: DeadlockHpBarConfig;
    crosshair: DeadlockCrosshairConfig;
    gameplay: DeadlockGameplayConfig;
    binds: DeadlockBindsConfig;
    deadVideoKeys: string[];
  }[] = [
    {
      id: "dl-main",
      name: "Main",
      createdAt: 1_760_000_000_000,
      updatedAt: 1_761_000_000_000,
      gameinfoMode: state === "deadlock-gameinfo-mismatch" ? "custom" : "stock_managed",
      gameinfoPgi: state === "deadlock-gameinfo-mismatch" ? "0x7b1e0a44" : "0x8a4f2c91",
      gameinfo:
        state === "deadlock-gameinfo-mismatch" ? previewGameinfoUpdated : gameinfoOf("game"),
      addonsEnabled: state !== "deadlock-gameinfo-mismatch",
      launchOptions: "-console -novid",
      mods: [
        {
          id: "dl-mod-1",
          name: "HUD++",
          author: "HoppCX, jcStani",
          version: "2.4",
          builtForClient: "6895",
          source: {
            kind: "gameBanana",
            id: 900_001,
            section: "mod",
            fileId: 900_0011,
            fileName: "hud--.zip",
            pageUrl: "https://gamebanana.com/mods/900001",
            author: "HoppCX, jcStani",
            version: "2.4",
          },
          enabled: true,
          blobSha256: "a1b2c3d4",
          bytes: 3_420_000,
          filesCount: 24,
          originalName: "hudpp.vpk",
          installedAt: 1_761_000_000,
          slot: 1,
          pakName: "pak01_dir.vpk",
          clientMismatch: false,
          conflictCount: 1,
        },
        {
          id: "dl-mod-2",
          name: "Clean Minimap Icons",
          author: "lane_clarity",
          version: "1.2",
          builtForClient: "6895",
          source: { kind: "local", fileName: "clean-minimap.vpk" },
          enabled: true,
          blobSha256: "b2c3d4e5",
          bytes: 1_180_000,
          filesCount: 14,
          originalName: "clean-minimap.vpk",
          installedAt: 1_761_010_000,
          slot: 2,
          pakName: "pak02_dir.vpk",
          clientMismatch: false,
          conflictCount: 1,
        },
        {
          id: "dl-mod-3",
          name: "Classic Footsteps",
          author: "acoustik",
          version: "0.9",
          builtForClient: "6400",
          source: {
            kind: "gameBanana",
            id: 900_004,
            section: "mod",
            fileId: 900_0041,
            fileName: "classic-footsteps.zip",
            pageUrl: "https://gamebanana.com/mods/900004",
            author: "acoustik",
            version: "0.9",
          },
          enabled: false,
          blobSha256: "c3d4e5f6",
          bytes: 2_650_000,
          filesCount: 18,
          originalName: "classic-footsteps.vpk",
          installedAt: 1_756_000_000,
          slot: null,
          pakName: null,
          clientMismatch: true,
          conflictCount: 0,
        },
      ],
      cfgFiles: [
        {
          path: "autoexec.cfg",
          text: [
            "fps_max 240",
            "volume 0.55",
            "citadel_crosshair_pip_gap 4",
            'bind "q" "+in_ability1"',
            "",
          ].join("\n"),
          readOnly: false,
        },
        { path: "gameinfo.gi", text: previewGameinfo, readOnly: false },
        {
          path: "practice.cfg",
          text: ["sv_cheats 1", "noclip", ""].join("\n"),
          readOnly: false,
        },
        {
          path: "user_convars_0_slot0.vcfg",
          text: [
            '"config"',
            "{",
            '\t"convars"',
            "\t{",
            '\t\t"citadel_camera_hero_fov"\t\t"90"',
            '\t\t"citadel_crosshair_pip_gap"\t\t"4"',
            "\t}",
            "}",
            "",
          ].join("\n"),
          readOnly: true,
        },
        {
          path: "video.txt",
          text: ['"video.cfg"', "{", '\t"setting.defaultres"\t\t"1920"', "}", ""].join("\n"),
          readOnly: true,
        },
        {
          path: "citadel_audio.cfg",
          text: ["audio_enable_vmix_mastering 0", ""].join("\n"),
          readOnly: true,
        },
      ],
      performance: {
        preset: "competitive_plus",
        overrides: {},
      },
      hitsounds: emptyHitsoundConfig(),
      hpBars: stockHpBarConfig(),
      crosshair: stockDeadlockCrosshairConfig(),
      gameplay: {
        mouseSensitivity: 1.25,
        cameraFov: 78,
        damageTextMode: 1,
        telemetryFpsShow: 2,
      },
      binds: {
        actions: {
          AbilityMelee: { key: "MOUSE4" },
          Ability1: { key: "1", key2: "MOUSE5" },
        },
        abilityQuickCast1: 3,
        abilityQuickCast2: 3,
        abilityQuickCast3: 3,
        abilityQuickCast4: 3,
        altCastMode: 2,
        consoleBinds: { F8: "disconnect" },
      },
      deadVideoKeys: [
        "setting.mem_level",
        "setting.r_citadel_motion_blur",
        "setting.r_particle_max_detail_level",
      ],
    },
    {
      id: "dl-vanilla",
      name: "Vanilla",
      createdAt: 1_759_000_000_000,
      updatedAt: 1_759_000_000_000,
      gameinfoMode: "stock_managed",
      gameinfoPgi: "0x8a4f2c91",
      gameinfo: gameinfoOf("game"),
      addonsEnabled: false,
      launchOptions: "",
      mods: [],
      cfgFiles: [
        {
          path: "user_convars_0_slot0.vcfg",
          text: ['"config"', "{", '\t"convars"', "\t{", "\t}", "}", ""].join("\n"),
          readOnly: true,
        },
        {
          path: "citadel_audio.cfg",
          text: ["audio_enable_vmix_mastering 0", ""].join("\n"),
          readOnly: true,
        },
      ],
      performance: {
        preset: "stock",
        overrides: {},
      },
      hitsounds: emptyHitsoundConfig(),
      hpBars: stockHpBarConfig(),
      crosshair: stockDeadlockCrosshairConfig(),
      gameplay: emptyDeadlockGameplayConfig(),
      binds: emptyDeadlockBindsConfig(),
      deadVideoKeys: [],
    },
  ];
  if (state === "deadlock-first-profile") deadlockProfiles = [];
  let activeDeadlockProfileId: string | null =
    state === "deadlock-first-profile" || state === "deadlock-no-active" ? null : "dl-main";
  let deadlockRunning = previewDeadlockLocked(state);

  function deadlockRootRequired(): DeadlockInstall {
    if (!deadlockConfirmed) {
      throw new BridgeError("Confirm a Deadlock install folder first.", "NoConfirmedRoot");
    }
    return deadlockConfirmed;
  }

  function refuseIfDeadlockRunningInPreview() {
    if (deadlockRunning) {
      throw new BridgeError(
        "Deadlock is running — execs is read-only until the game quits.",
        "GameRunning",
      );
    }
  }

  function deadlockGameInfoCheckFor(
    profile: (typeof deadlockProfiles)[number] | undefined,
  ): DeadlockGameInfoCheck {
    const mode = profile?.gameinfoMode ?? (deadlockLiveIsCustom ? "custom" : "stock_managed");
    const profilePgiVersion = profile?.gameinfoPgi ?? deadlockLivePgiVersion;
    const pgiMismatch =
      mode === "custom" &&
      deadlockLivePgiVersion !== null &&
      profilePgiVersion !== null &&
      deadlockLivePgiVersion !== profilePgiVersion;
    return {
      mode,
      livePgiVersion: deadlockLivePgiVersion,
      profilePgiVersion,
      pgiMismatch,
      addonsEnabled: profile?.addonsEnabled ?? true,
      liveIsCustom: deadlockLiveIsCustom,
    };
  }

  function recomputeDeadlockProfile(
    profile: (typeof deadlockProfiles)[number],
    clientVersion: string | null | undefined,
  ): DeadlockProfileDetail {
    const resolvedClientVersion = clientVersion ?? null;
    const enabled = profile.mods.filter((m) => m.enabled);
    const hasOverlap =
      enabled.some((m) => m.id === "dl-mod-1") && enabled.some((m) => m.id === "dl-mod-2");
    const conflicts = conflictsAmong(exportedDeadlockConflicts, enabled);
    if (hasOverlap) {
      const firstIdx = enabled.findIndex((m) => m.id === "dl-mod-1");
      const secondIdx = enabled.findIndex((m) => m.id === "dl-mod-2");
      const winner = firstIdx < secondIdx ? enabled[firstIdx] : enabled[secondIdx];
      const loser = firstIdx < secondIdx ? enabled[secondIdx] : enabled[firstIdx];
      conflicts.push({
        winnerId: winner.id,
        winnerName: winner.name,
        winnerSlot: (firstIdx < secondIdx ? firstIdx : secondIdx) + 1,
        loserId: loser.id,
        loserName: loser.name,
        loserSlot: (firstIdx < secondIdx ? secondIdx : firstIdx) + 1,
        sharedCount: 2,
        samplePaths: ["panorama/styles/citadel_hud_minimap.css", "panorama/layout/hud_minimap.xml"],
      });
    }
    let nextSlot = 1;
    const mods: DeadlockModView[] = profile.mods.map((mod) => {
      const slot = mod.enabled ? nextSlot++ : null;
      const conflictCount = conflicts.filter(
        (c) => c.winnerId === mod.id || c.loserId === mod.id,
      ).length;
      return {
        ...mod,
        slot,
        pakName: slot !== null ? `pak${String(slot).padStart(2, "0")}_dir.vpk` : null,
        clientMismatch:
          Boolean(mod.builtForClient) &&
          Boolean(clientVersion) &&
          mod.builtForClient !== clientVersion,
        conflictCount,
      };
    });
    profile.mods = mods;
    const perf = profile.performance;
    const extraCount = Object.keys(perf.extraConvars ?? {}).length;
    const gameinfoConvarCount =
      (perf.preset === "competitive_plus" ? 3 : 0) +
      (perf.overrides.aspectRatio && perf.overrides.aspectRatio > 0 ? 1 : 0) +
      (perf.overrides.ragdollDuration !== undefined && perf.overrides.ragdollDuration !== 5
        ? 1
        : 0) +
      (perf.overrides.healthBarTickAmount !== undefined &&
      perf.overrides.healthBarTickAmount !== 250
        ? 1
        : 0) +
      extraCount;
    const isPresetNonStock = perf.preset !== "stock";
    const performanceStatus: DeadlockPerfStatus = {
      videoFileFound: true,
      machineConvarsFound: true,
      deadVideoKeys: [...profile.deadVideoKeys],
      gameinfoConvarCount,
      videoKeyCount: isPresetNonStock ? 13 : 0,
      archiveConvarCount: isPresetNonStock ? 2 : 0,
      hasBaselineBackup: isPresetNonStock || gameinfoConvarCount > 0,
      note: null,
    };
    const { actions, consoleBinds, ...quickCasts } = cloneDeadlockBindsConfig(profile.binds);
    return {
      id: profile.id,
      name: profile.name,
      gameinfoMode: profile.gameinfoMode,
      gameinfoPgi: profile.gameinfoPgi,
      gameinfoCheck: deadlockGameInfoCheckFor(profile),
      gameinfo: structuredClone(profile.gameinfo),
      launchOptions: profile.launchOptions,
      mods: mods.map((m) => ({ ...m })),
      conflicts,
      cfgFiles: profile.cfgFiles.map((f) => ({ ...f })),
      clientVersion: resolvedClientVersion,
      performance: {
        preset: perf.preset,
        overrides: { ...perf.overrides },
        ...(perf.mods ? { mods: { ...perf.mods } } : {}),
        ...(perf.extraConvars ? { extraConvars: { ...perf.extraConvars } } : {}),
      },
      performanceStatus,
      hitsounds: cloneHitsoundConfig(profile.hitsounds),
      hpBars: cloneHpBarConfig(profile.hpBars),
      crosshair: cloneDeadlockCrosshairConfig(profile.crosshair),
      crosshairStatus: {
        heroSettingsFound: true,
        machineConvarsFound: true,
        hasBaselineBackup: profile.crosshair.enabled,
      },
      gameplay: cloneDeadlockGameplayConfig(profile.gameplay),
      gameplayStatus: {
        userConvarsFound: true,
        remoteUserConvarsFound: true,
        heroSettingsFound: true,
        machineConvarsFound: true,
        hasBaselineBackup: countManagedGameplayFields(profile.gameplay) > 0,
        managedCount: countManagedGameplayFields(profile.gameplay),
        live: {
          mouseSensitivity: 1.25,
          mouseSensitivityYScale: 1,
          mouseZoomSensitivityRatio: 1,
          cameraFov: 90,
          reduceCameraShake: false,
          lightSensitivityMode: true,
          damageTextMode: 1,
          showHealthValue: true,
          quickbuyEnabled: true,
          telemetryFpsShow: 2,
          telemetryPingShow: 1,
          telemetryNetShow: 1,
          muteUnfocused: true,
          ...profile.gameplay,
        },
      },
      binds: cloneDeadlockBindsConfig(profile.binds),
      bindsStatus: {
        keybindsFileFound: true,
        userKeysFound: true,
        remoteUserKeysFound: true,
        hasBaselineBackup: countManagedDeadlockBinds(profile.binds) > 0,
        managedCount: countManagedDeadlockBinds(profile.binds),
        live: {
          actions: {
            AbilityMelee: { key: "MOUSE4" },
            Ability1: { key: "1" },
            Ability2: { key: "2" },
            Ability3: { key: "3" },
            Ability4: { key: "4" },
            AbilityUpgrade1: { key: "1", modifier: "ALT" },
            AbilityUpgrade2: { key: "2", modifier: "ALT" },
            AbilityUpgrade3: { key: "3", modifier: "ALT" },
            AbilityUpgrade4: { key: "4", modifier: "ALT" },
            Item1: { key: "Z" },
            Item2: { key: "X" },
            Item3: { key: "ALT" },
            Item4: { key: "V" },
            Mantle: { key: "SPACE" },
            Roll: { key: "SHIFT" },
            Crouch: { key: "C" },
            OpenHeroSheet: { key: "B" },
            PurchaseQuickbuy: { key: "G" },
            PushToTalk: { key: "T" },
            ...actions,
          },
          abilityQuickCast1: 3,
          abilityQuickCast2: 3,
          abilityQuickCast3: 3,
          abilityQuickCast4: 3,
          itemQuickCast: 0,
          altCastMode: 2,
          ...quickCasts,
          consoleBinds: { F7: "toggleconsole", ...consoleBinds },
        },
      },
    };
  }

  function buildDeadlockLibrary(): DeadlockLibrary {
    const install = deadlockRootRequired();
    const active = deadlockProfiles.find((p) => p.id === activeDeadlockProfileId);
    const profiles: DeadlockProfileSummary[] = deadlockProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      modCount: p.mods.length,
      enabledModCount: p.mods.filter((m) => m.enabled).length,
      gameinfoMode: p.gameinfoMode,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
    return {
      deadlockRoot: install.path,
      activeProfileId: activeDeadlockProfileId,
      profiles,
      clientVersion: install.clientVersion ?? null,
      gameinfo: deadlockGameInfoCheckFor(active),
      liveAddonCount: active ? active.mods.filter((m) => m.enabled).length : 0,
    };
  }

  let exportedDeadlockConflicts: DeadlockModConflict[] = [];
  let exportedDeadlockMods: Promise<void> | null = null;
  /** The mods behind `pnpm dev`, installed in the first profile. */
  function addExportedDeadlockMods() {
    exportedDeadlockMods ??=
      readExportedDeadlock()?.then((found) => {
        const main = deadlockProfiles.find(({ id }) => id === "dl-main");
        if (!found || !main) return;
        main.mods = [...main.mods, ...found.mods];
        exportedDeadlockConflicts = found.conflicts;
      }) ?? null;
    return exportedDeadlockMods;
  }

  function refuseOtherDeadlockProfile(profileId: string | null) {
    if (profileId !== activeDeadlockProfileId)
      throw new BridgeError(
        "The active profile changed. This change was not saved.",
        "ProfileChanged",
      );
  }

  function requireActiveDeadlockProfile() {
    const install = deadlockRootRequired();
    const profile = deadlockProfiles.find((p) => p.id === activeDeadlockProfileId);
    if (!profile) {
      throw new BridgeError("Save or switch to a Deadlock profile first.", "UnknownProfile");
    }
    return { install, profile };
  }

  function deadlockProfileForChange(profileId: string | null) {
    deadlockRootRequired();
    refuseOtherDeadlockProfile(profileId);
    return requireActiveDeadlockProfile();
  }
  let previewDownloadBytes = 1_088_218;
  let previewHudBackups: HudBackup[] = [
    {
      id: "live/preview/rayshud",
      name: "rayshud",
      location: "TF2 folder",
      modifiedAt: 1790467200,
      bytes: 12_584_000,
      files: 120,
      revision: "preview-hud-backup",
    },
  ];
  /** The HUD with changes in TF2's folder that the profile has not saved yet. */
  let hudEditedInTf2 = state === "home" ? "m0rehud" : null;
  /** The HUD as it was put back from a copy, which is still there. */
  let hudPutBack: { id: string; hud: string } | null = null;
  let hudReplaced: { profile: string; hud: ReplacedHud } | null = null;
  const hudKey = (hud: HudRecord) => JSON.stringify([hud.id, hud.options]);
  // What a download of the exact version brings back is not copied, nor is a copy that was put
  // back and left alone. Anything else keeps the saved files, and an edited folder always stays.
  const keepPreviewHud = () => {
    const left = hudState.installed;
    const profile = requireDetail().id;
    hudReplaced = { profile, hud: { kind: "stock" } };
    if (!left) return;
    const name = left.id;
    const edited = hudEditedInTf2 === name;
    const putBack = hudPutBack;
    hudEditedInTf2 = null;
    hudPutBack = null;
    const hasOptions = Object.keys(left.options).length > 0;
    const offered = hudCatalog.find((entry) => entry.id === name);
    const sameVersion = offered?.install === "github" && offered.hash === left.hash;
    const downloadable = !!left.filesSha256 && sameVersion && !hasOptions;
    const same = !edited && putBack?.hud === hudKey(left) ? putBack.id : null;
    const kept: Pick<HudBackup, "id" | "location" | "bytes">[] = [];
    if (edited) kept.push({ id: `live/edited/${name}`, location: "TF2 folder", bytes: 31_457_280 });
    if (!downloadable && !same)
      kept.push({ id: `library/preview/${name}`, location: "Profile library", bytes: 31_100_000 });
    for (const copy of kept)
      if (!previewHudBackups.some((backup) => backup.id === copy.id))
        previewHudBackups.unshift({
          ...copy,
          name,
          modifiedAt: 1790553600,
          files: 214,
          revision: `preview-${copy.id}`,
        });
    const refTo = (id: string) => ({
      id,
      revision: previewHudBackups.find((backup) => backup.id === id)?.revision ?? "",
    });
    const saved = same ?? kept[kept.length - 1]?.id;
    if (saved) {
      const was = { hud: left, optionFiles: hasOptions ? refTo(saved) : null };
      hudReplaced = { profile, hud: { kind: "copy", ...refTo(kept[0]?.id ?? saved), was } };
    } else hudReplaced = { profile, hud: { kind: "download", id: name } };
  };
  let previewRetiredBytes = 20_159_439;
  let failNextAppPreferenceSave = state === "settings-app-failure";
  const hudCatalog =
    state === "settings-hud-browser" || state === "home"
      ? PREVIEW_HUD_BROWSER_CATALOG
      : PREVIEW_HUD_CATALOG;
  let installs = previewInstalls(state);
  let library: ProfileLibrary | null = previewLibrary(state);
  let restorePoints: RestorePoint[] = [];
  let restorePointKeep = 5;
  let files = PREVIEW_FILES.map((file) => ({ ...file }));
  let comfig: ComfigState = {
    ...PREVIEW_COMFIG_STATE,
    hasBaseVpk: true,
    hasComfigCustom: false,
    supportedLoader: !previewVanillaLayer(state),
    release: { version: "9.100.1", packages: {} },
    packageHashes: {},
  };
  /** Each move to or from mastercomfig by its restore point, to take it back. */
  const comfigBefore = new Map<
    string,
    { files: typeof files; comfig: ComfigState; launchOptions: string }
  >();
  let launchOptions = recommendedLaunchOptions();
  let steamLaunchOptions = "-novid";
  let hudState: HudUiState =
    state === "settings-hud-installed" ||
    state === "settings-hud-no-fit" ||
    state === "settings-hud-few-fit" ||
    state === "hud-ownership"
      ? previewInstalledState()
      : state === "home"
        ? {
            installed: {
              id: "m0rehud",
              hash: "4f00092352c34d3317e195db5a5c414b0143a898",
              source: "hudDb",
              options: {},
              filesSha256: "preview-m0rehud",
            },
            inferred: false,
            schemaSupported: false,
            catalogHash: null,
            updateAvailable: false,
          }
        : emptyHudState();
  const hudSchema =
    state === "settings-hud-no-fit"
      ? previewUnfitHudSchema(0)
      : state === "settings-hud-few-fit"
        ? previewUnfitHudSchema(3)
        : PREVIEW_HUD_SCHEMA;
  let hudOwnershipPending = state === "hud-ownership";
  const answeredPacks = new Set<string>();
  const packChangesLeft = () => {
    const all: AbsorbDelta = state === "absorb" ? previewPackDelta() : emptyAbsorbDelta();
    const open = (pack: string) => !answeredPacks.has(pack);
    return {
      library: library ?? emptyLibrary(BROWSED.path, true),
      delta: {
        ...all,
        packsAdded: all.packsAdded.filter(open),
        packsRemoved: all.packsRemoved.filter(open),
        cfgsMissing: open(CFG_FILES) ? all.cfgsMissing : [],
      },
      packReview: "preview-pack-review",
    };
  };
  const casualProblems = state === "settings-casual-problems";
  const casualPreview =
    state === "settings-casual" || casualProblems ? previewCasual(casualProblems) : null;
  const previewPackPictures = new Map(casualPreview?.pictures);
  let mods: ModRecord[] =
    casualPreview?.mods ??
    (state === "settings-mods" ? PREVIEW_PROFILE_MODS.map((m) => ({ ...m })) : []);
  const savedMods = new Map<string, ModRecord[]>();
  let modsPayload: PreloaderStatusPayload = casualPreview?.payload ?? {
    ...PREVIEW_MODS_STATUS,
    status: { ...PREVIEW_MODS_STATUS.status, untrackedModified: [] },
  };
  let pendingModImport: {
    token: string;
    id: number;
    fileId: number;
    section: GameBananaSection;
  } | null = null;
  const crosshairPixels: Record<string, { width: number; height: number; rgba: number[] }> = {};
  let crosshair = state === "settings-crosshair" ? previewCrosshairRecord() : null;
  let viewmodel = state === "settings-viewmodels" ? previewViewmodelRecord() : null;
  let hitsound: HitsoundRecord | null =
    state === "settings-sounds" ? { hit: { name: "quack", source: "community" } } : null;
  let importReadingHandler: (() => void) | null = null;
  let progressHandler: ((progress: SwitchProgress) => void) | null = null;
  let hudProgressHandler: ((progress: HudInstallProgress) => void) | null = null;
  const installProgressHandlers = new Set<(progress: GameBananaInstallProgress) => void>();
  let previewDownload: { key: string; stage: "running" | "cancelled" | "finished" } | null = null;
  let previewDownloaded: string | null = null;
  function cancelPreviewDownload(key: string) {
    if (previewDownload?.key !== key || previewDownload.stage !== "running")
      throw new BridgeError("Too late to cancel: the download has finished.", "DownloadFinished");
    previewDownload.stage = "cancelled";
  }
  /** A pretend transfer, so its progress and Cancel can be seen. */
  async function runPreviewDownload(key: string, onStep: (part: number) => void, stepMs = 150) {
    if (previewDownload?.stage === "running")
      throw new BridgeError(
        "Another download is running. Wait for it or cancel it first.",
        "DownloadBusy",
      );
    const own = { key, stage: "running" as "running" | "cancelled" | "finished" };
    previewDownload = own;
    for (let step = 0; step <= 10; step += 1) {
      onStep(step / 10);
      await new Promise((resolve) => setTimeout(resolve, stepMs));
      if (own.stage === "cancelled")
        throw new BridgeError("The download was cancelled.", "DownloadCancelled");
    }
    own.stage = "finished";
  }
  async function previewGameBananaDownload(
    section: GameBananaSection,
    id: number,
    file: GameBananaDownloadVariant,
  ) {
    const key = `${section}/${id}/${file.id}`;
    const totalBytes = file.sizeBytes ?? 4_200_000;
    const report = (stage: GameBananaInstallProgress["stage"], downloadedBytes: number) => {
      for (const handler of installProgressHandlers)
        handler({ section, id, fileId: file.id, stage, downloadedBytes, totalBytes });
    };
    if (previewDownloaded !== key)
      await runPreviewDownload(key, (part) => report("downloading", Math.round(totalBytes * part)));
    previewDownloaded = key;
    report("extracting", totalBytes);
  }
  // The browser fixture walks the same real stages with short pauses so the
  // install panel can be seen; it never skips or invents a step.
  let hudPreviews: HudPreview[] = [];
  let hudLook: { id: string; done: Promise<HudPreview> } | null = null;
  /** The last click wins: a preview of another HUD gives way at once. */
  function dropHudLook(id: string) {
    if (hudLook === null || hudLook.id === id) return;
    if (previewDownload?.key === `hud/${hudLook.id}` && previewDownload.stage === "running")
      previewDownload.stage = "cancelled";
    hudLook = null;
  }
  async function loadHudLook(id: string): Promise<HudPreview> {
    hudProgressHandler?.({ id, step: "downloading" });
    await runPreviewDownload(`hud/${id}`, () => {});
    hudProgressHandler?.({ id, step: "checking" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const preview = { id, bytes: 4_000_000 + (id.length % 7) * 6_300_000 };
    hudPreviews = [preview, ...hudPreviews.filter((known) => known.id !== id)];
    return preview;
  }
  async function previewHudStages(id: string) {
    dropHudLook(id);
    if (hudLook) await hudLook.done;
    if (!hudPreviews.some((known) => known.id === id)) {
      hudProgressHandler?.({ id, step: "downloading" });
      await runPreviewDownload(`hud/${id}`, () => {});
    }
    for (const step of ["checking", "installing"] as const) {
      hudProgressHandler?.({ id, step });
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  }
  let lifecycle = {
    launchingTf2: false,
    launchingDeadlock: false,
    steamVerification: false,
    installingUpdate: false,
  };

  /** Only packs that are still installed can offer particles. */
  function particleSources() {
    return (casualPreview?.sources ?? PREVIEW_PARTICLE_SOURCES).filter((source) =>
      mods.some((mod) => mod.id === source.modId && !mod.inactivePack),
    );
  }

  function detail(): ProfileDetail | null {
    const active = library?.profiles.find((profile) => profile.id === library?.activeProfileId);
    if (!active) {
      return null;
    }
    return {
      id: active.id,
      name: active.name,
      launchOptions,
      layer: comfig.supportedLoader ? "comfig" : "vanilla",
      files: [
        ...files.map((file) => file.path),
        ...(comfig.supportedLoader ? PREVIEW_PACKAGES : []),
      ].map((path) => ({
        path,
        sha256: sourceHash(files.find((file) => file.path === path)?.text ?? ""),
        storage: "exclusive" as const,
      })),
      hud: hudState.installed,
      hudRoots: hudState.installed ? [hudState.installed.id] : [],
      selectedHudRoot: hudState.installed?.id ?? null,
      crosshair,
      viewmodel,
      hitsound,
      mods,
    };
  }

  function requireDetail(): ProfileDetail {
    const next = detail();
    if (!next) {
      throw notInPreview("This profile action");
    }
    return next;
  }

  function filesContext() {
    const current = requireDetail();
    return {
      profileId: current.id,
      root: previewConfirmed(state)?.path ?? BROWSED.path,
      layer: current.layer,
    };
  }

  // Preview-only deterministic source identity. Native uses SHA-256 of bytes.
  function sourceHash(text: string): string {
    return `preview:${text}`;
  }

  function upsert(path: string, text: string) {
    files = files.some((file) => file.path === path)
      ? files.map((file) => (file.path === path ? { path, text } : file))
      : [...files, { path, text }];
  }

  /** What the cfgs do: the managed ones by their settings, in any order. */
  function comfigRevision(): string {
    const cfgs = files.flatMap(({ path, text }) => {
      const managed = /\/execs_(binds|gameplay)\.cfg$/.test(path);
      const auto = path.endsWith("/autoexec.cfg");
      if (!managed && !auto) return [[path, text]];
      const lines = text
        .split("\n")
        .map((line) => (managed ? line.replaceAll('"', "") : line).trim())
        .filter(
          (line) =>
            line !== "" && !(managed ? line.startsWith("//") : line.endsWith(MANAGED_EXEC_COMMENT)),
        );
      if (lines.length === 0) return [];
      return [[path, managed ? lines.sort() : lines]];
    });
    return JSON.stringify([cfgs.sort(), comfig.supportedLoader, launchOptions]);
  }

  /** The profile's own cfgs change folder and every exec of them follows. */
  async function previewComfigMove(preset: ComfigState["preset"] | null): Promise<ComfigMove> {
    if (previewLocked(state))
      throw new BridgeError("Close TF2 before changing files.", "GameRunning");
    const current = requireDetail();
    const toComfig = preset !== null;
    if (toComfig === comfig.supportedLoader)
      throw new BridgeError(
        toComfig
          ? "This profile already uses mastercomfig."
          : "This profile doesn't use mastercomfig.",
        "Unknown",
      );
    await new Promise((resolve) => setTimeout(resolve, 900));
    const label = toComfig ? "Before mastercomfig" : "Before leaving mastercomfig";
    const restorePoint = { ...(await api.createRestorePoint(current.id, label)), automatic: true };
    restorePoints = [
      restorePoint,
      ...restorePoints.slice(1).filter((point) => !(point.automatic && point.label === label)),
    ];
    comfigBefore.set(restorePoint.id, { files, comfig, launchOptions });
    const [from, to] = toComfig ? ["", "overrides/"] : ["overrides/", ""];
    const moved = files
      .map((file) => file.path.slice("tf/cfg/".length))
      .filter(
        (name) =>
          name.startsWith(from) && /^(autoexec|execs_\w+)\.cfg$/.test(name.slice(from.length)),
      )
      .map((name) => name.slice(from.length, -".cfg".length));
    const follow = (text: string) =>
      moved.reduce(
        (next, stem) =>
          next.replace(new RegExp(`(\\bexec )${from}${stem}(?![\\w/])`, "g"), `$1${to}${stem}`),
        text,
      );
    files = files.map((file) => {
      const stem = moved.find((name) => file.path === `tf/cfg/${from}${name}.cfg`);
      return {
        path: stem ? `tf/cfg/${to}${stem}.cfg` : file.path,
        text: follow(file.text),
      };
    });
    launchOptions = follow(launchOptions);
    comfig = toComfig
      ? { ...comfig, preset, modules: {}, addons: [], supportedLoader: true, hasBaseVpk: true }
      : { ...comfig, modules: {}, addons: [], supportedLoader: false, hasBaseVpk: false };
    return { detail: requireDetail(), restorePoint, revision: comfigRevision() };
  }

  /** Replay the real switch stages through whatever listener is registered. */
  function emitSwitchSteps() {
    for (const step of SWITCH_STEPS) {
      progressHandler?.({ step: step.id, detail: null });
    }
  }

  function addProfile(name: string, activate: boolean): ProfileLibrary {
    const base = library ?? emptyLibrary(BROWSED.path, true);
    const profile = previewSavedProfile(name || "Fresh", base.profiles.length + 1);
    library = {
      ...base,
      initialized: true,
      usable: true,
      activeProfileId: activate ? profile.id : (base.activeProfileId ?? profile.id),
      profiles: [...base.profiles, profile],
    };
    return library;
  }

  async function previewInstallGameBanana(
    id: number,
    fileId: number,
    section: GameBananaSection,
  ): Promise<ProfileDetail> {
    const listing = previewGameBananaListing(id, section);
    const variants = await api.gameBananaDownloadVariants(id, section);
    // A short pause so the fixture shows the card's install overlay.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (listing?.route !== "mod" || !variants.some((file) => file.id === fileId)) {
      throw notInPreview(`Installing mod ${id}`);
    }
    if (
      !mods.some(
        (mod) =>
          mod.source.kind === "gamebanana" &&
          mod.source.id === id &&
          mod.source.url === listing.url,
      )
    ) {
      mods = [
        ...mods,
        {
          id: section === "sound" ? `gb-sound-${id}` : `gb-${id}`,
          name: listing.name,
          source: { kind: "gamebanana", id, url: listing.url },
          pack: `${listing.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.vpk`,
          files: 12,
          bytes: 4_200_000,
          installedAt: new Date().toISOString(),
        },
      ];
      modsPayload = { ...modsPayload, profileParticleSources: particleSources() };
    }
    return requireDetail();
  }

  let scene: Promise<SceneState> | null = null;
  function loadScene(): Promise<SceneState> {
    scene ??= readExportedScene().then((exported) => {
      if (state === "home" && exported)
        mods = [
          ...mods,
          ...exported.mods.filter((mod) => mod.manage !== null).map((mod) => sceneModRecord(mod)),
        ];
      return exported ?? previewSceneState();
    });
    return scene;
  }
  async function sceneModsFor(cls: string, item: number | null): Promise<string[]> {
    const entry = previewSceneFor(await loadScene(), mods).classes.find(
      (candidate) => candidate.id === cls,
    );
    const weapon = entry?.weapons.find((candidate) => candidate.item === item);
    return [...(weapon?.mods ?? []), ...(entry?.mods ?? [])].filter((id) =>
      mods.some((mod) => mod.id === id && !mod.inactivePack),
    );
  }

  const api: Api = {
    async setBindMouseCapture() {},
    ...createInventorySimulation(),
    async getInventoryIcons(paths) {
      return readExportedPictures("icon", paths);
    },
    // --- finder -------------------------------------------------------------
    async scanTf2Installs() {
      return installs;
    },
    async browseTf2Root() {
      if (!installs.some((item) => item.path === BROWSED.path)) {
        installs = [...installs, BROWSED];
      }
      return BROWSED;
    },
    async confirmTf2Root(path: string) {
      if (!library) {
        library = emptyLibrary(path, true);
      }
      return { path };
    },
    async getTf2Root() {
      return previewConfirmed(state);
    },
    async getMissingTf2Root() {
      return state === "tf2-missing" ? PREVIEW_MISSING_ROOT : null;
    },
    async getTf2WriteLock() {
      return { running: previewLocked(state) };
    },
    async getLifecycleStatus() {
      return lifecycle;
    },
    async onTf2Running() {
      // The preview never changes lock state; the seed from `getTf2WriteLock`
      // is the whole story.
      return () => {};
    },
    async onTf2LockUnavailable() {
      return () => {};
    },
    async scanDeadlockInstalls() {
      return deadlockInstalls;
    },
    async browseDeadlockRoot() {
      if (!deadlockInstalls.some((item) => item.path === DEADLOCK_BROWSED.path)) {
        deadlockInstalls = [...deadlockInstalls, DEADLOCK_BROWSED];
      }
      return DEADLOCK_BROWSED;
    },
    async confirmDeadlockRoot(path: string) {
      deadlockConfirmed = {
        path,
        clientVersion: DEADLOCK_BROWSED.clientVersion,
      };
      if (!deadlockInstalls.some((item) => item.path === path)) {
        deadlockInstalls = [...deadlockInstalls, deadlockConfirmed];
      }
      return deadlockConfirmed;
    },
    async getDeadlockRoot() {
      return deadlockConfirmed;
    },
    async getMissingDeadlockRoot() {
      return state === "deadlock-missing" ? PREVIEW_DEADLOCK_MISSING_ROOT : null;
    },
    async getDeadlockWriteLock() {
      return { running: deadlockRunning };
    },
    async onDeadlockRunning(handler: (running: boolean) => void) {
      if (state !== "deadlock-quitting") return () => {};
      const timer = setTimeout(() => {
        deadlockRunning = false;
        handler(false);
      }, 5_000);
      return () => clearTimeout(timer);
    },
    async onDeadlockLockUnavailable() {
      return () => {};
    },
    async launchDeadlock() {
      if (!deadlockConfirmed) {
        throw new BridgeError("Choose your Deadlock folder first.", "NoConfirmedRoot");
      }
      if (deadlockRunning) {
        throw new BridgeError(
          "Deadlock is running — execs is read-only until the game quits.",
          "GameRunning",
        );
      }
    },
    async cancelDeadlockLaunch() {
      lifecycle = { ...lifecycle, launchingDeadlock: false };
      return true;
    },
    async getDeadlockLibrary() {
      return buildDeadlockLibrary();
    },
    async getDeadlockProfileDetail() {
      await addExportedDeadlockMods();
      const install = deadlockRootRequired();
      const profile = deadlockProfiles.find((p) => p.id === activeDeadlockProfileId);
      if (!profile) return null;
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async captureDeadlockProfile(name: string) {
      refuseIfDeadlockRunningInPreview();
      deadlockRootRequired();
      const trimmed = name.trim();
      if (!trimmed) throw new BridgeError("Enter a profile name.", "Io");
      const active = deadlockProfiles.find((p) => p.id === activeDeadlockProfileId);
      const id = `dl-${deadlockProfiles.length + 1}`;
      const now = Date.now();
      deadlockProfiles = [
        ...deadlockProfiles,
        {
          id,
          name: trimmed,
          createdAt: now,
          updatedAt: now,
          gameinfoMode: active?.gameinfoMode ?? "stock_managed",
          gameinfoPgi: deadlockLivePgiVersion,
          gameinfo: gameinfoOf("game"),
          addonsEnabled: true,
          launchOptions: active?.launchOptions ?? "",
          mods: active ? active.mods.map((m) => ({ ...m })) : [],
          cfgFiles: active ? active.cfgFiles.map((f) => ({ ...f })) : [],
          performance: active
            ? {
                preset: active.performance.preset,
                overrides: { ...active.performance.overrides },
              }
            : { preset: "stock", overrides: {} },
          hitsounds: active ? cloneHitsoundConfig(active.hitsounds) : emptyHitsoundConfig(),
          hpBars: active ? cloneHpBarConfig(active.hpBars) : stockHpBarConfig(),
          crosshair: active
            ? cloneDeadlockCrosshairConfig(active.crosshair)
            : stockDeadlockCrosshairConfig(),
          gameplay: active
            ? cloneDeadlockGameplayConfig(active.gameplay)
            : emptyDeadlockGameplayConfig(),
          binds: active ? cloneDeadlockBindsConfig(active.binds) : emptyDeadlockBindsConfig(),
          deadVideoKeys: active ? [...active.deadVideoKeys] : [],
        },
      ];
      activeDeadlockProfileId = id;
      return buildDeadlockLibrary();
    },
    async createDeadlockProfile(name: string, activate = true) {
      refuseIfDeadlockRunningInPreview();
      deadlockRootRequired();
      const trimmed = name.trim();
      if (!trimmed) throw new BridgeError("Enter a profile name.", "Io");
      const id = `dl-${deadlockProfiles.length + 1}`;
      const now = Date.now();
      deadlockProfiles = [
        ...deadlockProfiles,
        {
          id,
          name: trimmed,
          createdAt: now,
          updatedAt: now,
          gameinfoMode: "stock_managed",
          gameinfoPgi: deadlockLivePgiVersion,
          gameinfo: gameinfoOf("game"),
          addonsEnabled: false,
          launchOptions: "",
          mods: [],
          cfgFiles: [],
          performance: { preset: "stock", overrides: {} },
          hitsounds: emptyHitsoundConfig(),
          hpBars: stockHpBarConfig(),
          crosshair: stockDeadlockCrosshairConfig(),
          gameplay: emptyDeadlockGameplayConfig(),
          binds: emptyDeadlockBindsConfig(),
          deadVideoKeys: [],
        },
      ];
      if (activate) activeDeadlockProfileId = id;
      return buildDeadlockLibrary();
    },
    async switchDeadlockProfile(id: string) {
      refuseIfDeadlockRunningInPreview();
      deadlockRootRequired();
      const target = deadlockProfiles.find((p) => p.id === id);
      if (!target) throw new BridgeError("Deadlock profile not found.", "Io");
      activeDeadlockProfileId = target.id;
      return buildDeadlockLibrary();
    },
    async renameDeadlockProfile(id: string, name: string) {
      refuseIfDeadlockRunningInPreview();
      deadlockRootRequired();
      const trimmed = name.trim();
      if (!trimmed) throw new BridgeError("Enter a profile name.", "Io");
      deadlockProfiles = deadlockProfiles.map((p) =>
        p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p,
      );
      return buildDeadlockLibrary();
    },
    async deleteDeadlockProfile(id: string) {
      refuseIfDeadlockRunningInPreview();
      deadlockRootRequired();
      deadlockProfiles = deadlockProfiles.filter((p) => p.id !== id);
      if (activeDeadlockProfileId === id) {
        activeDeadlockProfileId = null;
      }
      return buildDeadlockLibrary();
    },
    async finishDeadlockChange() {
      return false;
    },
    async takeInDeadlockEdits() {
      return null;
    },
    async repairDeadlockGameinfo(profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      const { changes } = profile.gameinfo;
      const lines = changes
        .filter(({ fits }) => fits)
        .map(({ key, yours }) => `\t\t"${key}"\t"${yours}"\n`);
      profile.cfgFiles = profile.cfgFiles.map((file) =>
        file.path === "gameinfo.gi"
          ? {
              ...file,
              text: file.text.replace("ConVars\n\t{\n", (block) => block + lines.join("")),
            }
          : file,
      );
      profile.gameinfo = { ...gameinfoOf("yours"), changes: changes.filter(({ fits }) => !fits) };
      profile.gameinfoMode = "custom";
      profile.addonsEnabled = profile.mods.some((mod) => mod.enabled);
      profile.gameinfoPgi = deadlockLivePgiVersion;
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async resetDeadlockProfileGameinfoToStock(profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      profile.gameinfoMode = "stock_managed";
      profile.gameinfoPgi = deadlockLivePgiVersion;
      profile.gameinfo = gameinfoOf("game");
      profile.cfgFiles = profile.cfgFiles.map((file) =>
        file.path === "gameinfo.gi" ? { ...file, text: previewGameinfo } : file,
      );
      deadlockLiveIsCustom = false;
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async installDeadlockGameBananaMod(
      id: number,
      fileId: number,
      section: GameBananaSection = "mod",
      profileId: string,
    ): Promise<DeadlockModInstallOutcome | { kind: "cancelled" }> {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      const listing = previewGameBananaListing(id, section);
      const variants = await api.gameBananaDownloadVariants(id, section);
      const pickedVariant = variants.find((v) => v.id === fileId);
      const totalBytes = pickedVariant?.sizeBytes ?? 4_200_000;
      const report = (stage: GameBananaInstallProgress["stage"], downloadedBytes: number) => {
        for (const handler of installProgressHandlers)
          handler({ section, id, fileId, stage, downloadedBytes, totalBytes });
      };
      try {
        await runPreviewDownload(
          `deadlock/${section}/${id}/${fileId}`,
          (part) => report("downloading", Math.round(totalBytes * part)),
          // Big files take long enough to reach for Cancel.
          totalBytes > 100_000_000 ? 300 : 36,
        );
      } catch (error) {
        if (error instanceof BridgeError && error.code === "DownloadCancelled")
          return { kind: "cancelled" };
        throw error;
      }
      report("installing", totalBytes);
      refuseOtherDeadlockProfile(profileId);
      if (!listing || !pickedVariant) {
        throw notInPreview(`Installing Deadlock mod ${id}`);
      }
      if (
        !profile.mods.some(
          (m) =>
            m.source.kind === "gameBanana" &&
            m.source.id === id &&
            m.source.section === section &&
            m.source.fileId === fileId,
        )
      ) {
        const label =
          variants.length > 1 && pickedVariant.description
            ? `${listing.name} — ${pickedVariant.description}`
            : listing.name;
        profile.mods = [
          ...profile.mods,
          {
            id: `dl-gb-${id}-${fileId}`,
            name: label,
            author: listing.author,
            version: "1.0",
            builtForClient: install.clientVersion ?? null,
            source: {
              kind: "gameBanana",
              id,
              section,
              fileId,
              fileName: pickedVariant.fileName,
              pageUrl: listing.url,
              author: listing.author,
              version: "1.0",
            },
            enabled: true,
            blobSha256: `gb-${id}-${fileId}`,
            bytes: pickedVariant.sizeBytes ?? 2_100_000,
            filesCount: 16,
            originalName: `${pickedVariant.fileName.replace(/\.[^.]+$/, "")}.vpk`,
            installedAt: Math.floor(Date.now() / 1000),
            slot: null,
            pakName: null,
            clientMismatch: false,
            conflictCount: 0,
          },
        ];
        profile.addonsEnabled = true;
      }
      return {
        kind: "installed",
        detail: recomputeDeadlockProfile(profile, install.clientVersion),
      };
    },
    async importDeadlockModDialog(profileId: string): Promise<DeadlockModInstallOutcome | null> {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      if (state === "deadlock-choose-mods") {
        return {
          kind: "chooseVpks",
          stagingId: "preview-staging",
          archiveName: "ability-icons.zip",
          displayName: "Ability Icons",
          entries: PREVIEW_DEADLOCK_STAGED_VPKS.map((entry) => ({ ...entry })),
        };
      }
      const id = `dl-local-${profile.mods.length + 1}`;
      profile.mods = [
        ...profile.mods,
        {
          id,
          name: `Custom Addon ${profile.mods.length + 1}`,
          author: null,
          version: null,
          builtForClient: install.clientVersion ?? null,
          source: { kind: "local", fileName: `custom-addon-${profile.mods.length + 1}.vpk` },
          enabled: true,
          blobSha256: id,
          bytes: 840_000,
          filesCount: 9,
          originalName: `custom-addon-${profile.mods.length + 1}.vpk`,
          installedAt: Math.floor(Date.now() / 1000),
          slot: null,
          pakName: null,
          clientMismatch: false,
          conflictCount: 0,
        },
      ];
      profile.addonsEnabled = true;
      return {
        kind: "installed",
        detail: recomputeDeadlockProfile(profile, install.clientVersion),
      };
    },
    async confirmDeadlockStagedMod(_stagingId: string, selectedPaths: string[], profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      for (const entry of PREVIEW_DEADLOCK_STAGED_VPKS) {
        if (!selectedPaths.includes(entry.archivePath)) continue;
        const id = `dl-local-${profile.mods.length + 1}`;
        profile.mods = [
          ...profile.mods,
          {
            id,
            name: entry.title,
            author: null,
            version: null,
            builtForClient: entry.builtForClient ?? null,
            source: { kind: "local", fileName: "ability-icons.zip" },
            enabled: true,
            blobSha256: id,
            bytes: entry.bytes,
            filesCount: entry.filesCount,
            originalName: entry.archivePath,
            installedAt: Math.floor(Date.now() / 1000),
            slot: null,
            pakName: null,
            clientMismatch: false,
            conflictCount: 0,
          },
        ];
      }
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async cancelDeadlockStagedMod() {},
    async setDeadlockMods({ switches, order }, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      const ids = new Set(profile.mods.map(({ id }) => id));
      if (switches.some(({ id }) => !ids.has(id)))
        throw new BridgeError("Deadlock mod not found.", "Io");
      if (order && (order.length !== ids.size || new Set([...order, ...ids]).size !== ids.size))
        throw new BridgeError(
          "Reorder list must contain every mod in the profile exactly once.",
          "Io",
        );
      const wanted = new Map(switches.map(({ id, enabled }) => [id, enabled]));
      const mods = profile.mods.map((mod) => ({
        ...mod,
        enabled: wanted.get(mod.id) ?? mod.enabled,
      }));
      if (order) mods.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      profile.mods = mods;
      profile.addonsEnabled = mods.some((mod) => mod.enabled);
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async removeDeadlockMod(modId: string, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { install, profile } = deadlockProfileForChange(profileId);
      profile.mods = profile.mods.filter((m) => m.id !== modId);
      if (modId === "execs-deadlock-hitsounds") {
        profile.hitsounds = emptyHitsoundConfig();
      } else if (profile.performance.mods) {
        if (modId === "execs-perf-sound-cap") {
          profile.performance.mods.soundUpdateCap = false;
        } else if (modId === "execs-perf-particles") {
          profile.performance.mods.particlePruning = "off";
        } else if (modId === "execs-perf-brighter-lighting") {
          profile.performance.mods.brighterLighting = false;
        } else if (modId === "execs-perf-low-detail-map") {
          profile.performance.mods.lowDetailMap = false;
        }
      }
      if (modId === "execs-deadlock-hpbars") {
        profile.hpBars = stockHpBarConfig();
      }
      profile.addonsEnabled = profile.mods.some((m) => m.enabled);
      return recomputeDeadlockProfile(profile, install.clientVersion);
    },
    async getDeadlockLaunchSyncStatus() {
      const { profile } = requireActiveDeadlockProfile();
      return {
        profileOptions: profile.launchOptions,
        steamOptions: deadlockSteamLaunchOptions,
        inSync:
          deadlockSteamLaunchOptions !== null &&
          profile.launchOptions === deadlockSteamLaunchOptions,
        steamRunning: false,
      };
    },
    async setDeadlockLaunchOptions(options: string, writeSteam: boolean, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const cleaned = Array.from(options)
        .filter((ch) => ch.charCodeAt(0) >= 32)
        .join("")
        .replace(/\s+(-autoconfig|-default|\+quit)(?=\s|$)/gi, "")
        .trim();
      profile.launchOptions = cleaned;
      if (writeSteam) {
        deadlockSteamLaunchOptions = cleaned;
      }
      return {
        launchOptions: cleaned,
        steamWrite: writeSteam ? ("written" as const) : ("not_requested" as const),
      };
    },
    async adoptDeadlockSteamLaunchOptions(profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const adopted = deadlockSteamLaunchOptions ?? "";
      profile.launchOptions = adopted;
      return {
        launchOptions: adopted,
        steamWrite: "written" as const,
      };
    },
    async getDeadlockCfgFiles() {
      const { profile } = requireActiveDeadlockProfile();
      return profile.cfgFiles.map((f) => ({ ...f }));
    },
    async saveDeadlockCfgFile(path: string, text: string, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const problem = path === "gameinfo.gi" ? null : validateDeadlockCfgPath(path);
      if (problem) throw new BridgeError(problem, "Io");
      if (path === "gameinfo.gi") {
        profile.gameinfoMode = "custom";
        profile.gameinfo = gameinfoOf("yours");
      }
      const existing = profile.cfgFiles.findIndex((f) => f.path === path);
      if (existing >= 0) {
        profile.cfgFiles = profile.cfgFiles.map((f, i) => (i === existing ? { ...f, text } : f));
      } else {
        profile.cfgFiles = [...profile.cfgFiles, { path, text, readOnly: false }].sort((a, b) =>
          a.path.localeCompare(b.path),
        );
      }
      return profile.cfgFiles.map((f) => ({ ...f }));
    },
    async deleteDeadlockCfgFile(path: string, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.cfgFiles = profile.cfgFiles.filter((f) => f.path !== path);
      return profile.cfgFiles.map((f) => ({ ...f }));
    },
    async setDeadlockPerfConfig(config: DeadlockPerfConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const mods = config.mods ?? {
        soundUpdateCap: false,
        particlePruning: "off" as const,
        brighterLighting: false,
        lowDetailMap: false,
      };
      profile.performance = {
        preset: config.preset,
        overrides: { ...config.overrides },
        ...(mods.soundUpdateCap ||
        mods.particlePruning !== "off" ||
        mods.brighterLighting ||
        mods.lowDetailMap
          ? { mods: { ...mods } }
          : {}),
        ...(config.extraConvars && Object.keys(config.extraConvars).length > 0
          ? { extraConvars: { ...config.extraConvars } }
          : {}),
      };
      const perfDefs: Array<{
        id: string;
        enabled: boolean;
        packId: string;
        name: string;
        bytes: number;
        filesCount: number;
        fileName: string;
      }> = [
        {
          id: "execs-perf-sound-cap",
          enabled: mods.soundUpdateCap,
          packId: "sound_update_cap",
          name: "execs Sound update cap",
          bytes: 10_240,
          filesCount: 2,
          fileName: "execs-sound-update-cap.vpk",
        },
        {
          id: "execs-perf-particles",
          enabled: mods.particlePruning !== "off",
          packId:
            mods.particlePruning === "reduced_tracers"
              ? "particle_pruning_reduced"
              : "particle_pruning_standard",
          name:
            mods.particlePruning === "reduced_tracers"
              ? "execs Particle pruning (Reduced tracers)"
              : "execs Particle pruning",
          bytes: mods.particlePruning === "reduced_tracers" ? 3_200_000 : 2_400_000,
          filesCount: mods.particlePruning === "reduced_tracers" ? 2100 : 1650,
          fileName: "execs-particle-pruning.vpk",
        },
        {
          id: "execs-perf-brighter-lighting",
          enabled: mods.brighterLighting,
          packId: "brighter_lighting",
          name: "execs Brighter lighting",
          bytes: 28_672,
          filesCount: 18,
          fileName: "execs-brighter-lighting.vpk",
        },
        {
          id: "execs-perf-low-detail-map",
          enabled: mods.lowDetailMap,
          packId: "low_detail_map",
          name: "execs Low detail map",
          bytes: 12_800_000,
          filesCount: 1848,
          fileName: "execs-low-detail-map.vpk",
        },
      ];
      for (const def of perfDefs) {
        const idx = profile.mods.findIndex((m) => m.id === def.id);
        if (!def.enabled) {
          if (idx >= 0) profile.mods.splice(idx, 1);
          continue;
        }
        const rec = {
          id: def.id,
          name: def.name,
          author: "execs",
          version: def.id === "execs-perf-brighter-lighting" ? "2" : "1",
          builtForClient: deadlockConfirmed?.clientVersion ?? "6897",
          source: { kind: "perfMod" as const, packId: def.packId },
          enabled: true,
          blobSha256: def.id,
          bytes: def.bytes,
          filesCount: def.filesCount,
          originalName: def.fileName,
          installedAt: Math.floor(Date.now() / 1000),
          slot: null,
          pakName: null,
          clientMismatch: false,
          conflictCount: 0,
        };
        if (idx >= 0) {
          profile.mods[idx] = rec;
        } else {
          profile.mods.push(rec);
        }
      }
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async rebuildDeadlockPerfMods(profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const targetClient = deadlockConfirmed?.clientVersion ?? "6897";
      profile.mods = profile.mods.map((m) =>
        m.source.kind === "perfMod"
          ? {
              ...m,
              version: m.id === "execs-perf-brighter-lighting" ? "2" : "1",
              builtForClient: targetClient,
              packOutdated: false,
            }
          : m,
      );
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async cleanDeadlockVideoDeadKeys(profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const removedKeys = [...profile.deadVideoKeys];
      profile.deadVideoKeys = [];
      profile.updatedAt = Date.now();
      return {
        removedKeys,
        detail: recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion),
      };
    },
    async importDeadlockConfigDialog(
      profileId: string,
    ): Promise<DeadlockConfigImportReview | null> {
      refuseIfDeadlockRunningInPreview();
      deadlockProfileForChange(profileId);
      return {
        fileName: "community_gameinfo.gi",
        fileKind: "gameinfo",
        matchedSettings: [
          {
            settingId: "aspectRatio",
            label: "Field of View (aspect ratio)",
            targetFile: "gameinfo.gi",
            currentValue: "0 (Stock)",
            importedValue: "2.15",
          },
          {
            settingId: "ragdollDuration",
            label: "Hero ragdoll duration",
            targetFile: "gameinfo.gi",
            currentValue: "5",
            importedValue: "2s",
          },
        ],
        overridesPatch: {
          aspectRatio: 2.15,
          ragdollDuration: 2,
        },
        extraConvars: {
          citadel_hud_objective_health_idle_timeout: "5",
        },
        pgiSectionWarnings: [
          "Skipped SceneSystem section edits — Deadlock matchmaking checks SceneSystem (UnverifiedPGI).",
        ],
        blockedConvars: ["r_shadows"],
        ignoredKeys: [],
        skippedHardwareKeys: [],
        skippedLineCount: 4,
      };
    },
    async applyDeadlockConfigImport(
      overrides: DeadlockPerfOverrides,
      extraConvars: Record<string, string>,
      _packStagingId: string | null | undefined,
      _selectedPackVpks: string[] | undefined,
      profileId: string,
    ) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      const nextExtra = {
        ...(profile.performance.extraConvars ?? {}),
        ...extraConvars,
      };
      profile.performance = {
        ...profile.performance,
        overrides: {
          ...profile.performance.overrides,
          ...overrides,
        },
        ...(Object.keys(nextExtra).length > 0 ? { extraConvars: nextExtra } : {}),
      };
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async pickDeadlockHitsoundDialog(): Promise<DeadlockHitsoundAssetInfo | null> {
      const name = "custom-ding.wav";
      const sha256 = "a".repeat(64);
      return {
        sha256,
        name,
        waveform: buildPreviewHitsoundWaveform(`custom:${sha256}`),
      };
    },
    async importDeadlockHitsoundBytes(
      fileName: string,
      _bytes: number[],
    ): Promise<DeadlockHitsoundAssetInfo> {
      const sha256 = "b".repeat(64);
      return {
        sha256,
        name: fileName,
        waveform: buildPreviewHitsoundWaveform(`custom:${fileName}`),
      };
    },
    async previewComfigSound(hash: string): Promise<ArrayBuffer> {
      return buildPreviewHitsoundWav({
        source: { kind: "custom", sha256: hash.slice(0, 64), name: "comfig" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      });
    },
    async importDeadlockComfigSound(
      hash: string,
      name: string,
    ): Promise<DeadlockHitsoundAssetInfo> {
      const sha256 = hash.slice(0, 64).padEnd(64, "c");
      return {
        sha256,
        name,
        waveform: buildPreviewHitsoundWaveform(`comfig:${hash}`),
      };
    },
    async deadlockSoundMods() {
      return soundMods as DeadlockSoundMod[];
    },
    async previewDeadlockSoundMod(file: number) {
      return api.previewComfigSound(String(file).padStart(64, "0"));
    },
    async importDeadlockSoundMod(file: number, _pack, _sound, name) {
      return api.importDeadlockComfigSound(String(file).padStart(64, "0"), name);
    },
    async inspectDeadlockHitsoundSource(source: DeadlockHitsoundSource) {
      if (source.kind === "stock") return null;
      return buildPreviewHitsoundWaveform(hitsoundSourceKey(source));
    },
    async renderDeadlockHitsoundPreview(slot: DeadlockHitsoundSlot) {
      return buildPreviewHitsoundWav(slot);
    },
    async setDeadlockHitsoundsConfig(config: DeadlockHitsoundConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.hitsounds = cloneHitsoundConfig(config);
      const customSlots = customHitsoundCount(config);
      const modId = "execs-deadlock-hitsounds";
      const existingIdx = profile.mods.findIndex((m) => m.id === modId);
      if (customSlots > 0) {
        const record: DeadlockModView = {
          id: modId,
          name: "execs Custom Sounds",
          author: "execs",
          version: null,
          builtForClient: null,
          source: { kind: "hitsoundPack" },
          enabled: existingIdx >= 0 ? profile.mods[existingIdx].enabled : true,
          blobSha256: "e".repeat(64),
          bytes: customSlots * 28_000,
          filesCount: customSlots * 6 + 1,
          originalName: "execs-custom-sounds.vpk",
          installedAt: Math.floor(Date.now() / 1000),
          slot: 1,
          pakName: "pak01_dir.vpk",
          clientMismatch: false,
          conflictCount: 0,
        };
        if (existingIdx >= 0) {
          profile.mods[existingIdx] = record;
        } else {
          profile.mods = [record, ...profile.mods];
        }
      } else if (existingIdx >= 0) {
        profile.mods = profile.mods.filter((m) => m.id !== modId);
      }
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async setDeadlockHpBarsConfig(config: DeadlockHpBarConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.hpBars = cloneHpBarConfig(config);
      const modId = "execs-deadlock-hpbars";
      const existingIdx = profile.mods.findIndex((m) => m.id === modId);
      if (config.enabled) {
        const hasShapeMasks = config.shape === "beveled" || config.shape === "slanted";
        const record: DeadlockModView = {
          id: modId,
          name: "execs HP Bars",
          author: "execs",
          version: "1.0",
          builtForClient: null,
          source: { kind: "hpBarPack" },
          enabled: existingIdx >= 0 ? profile.mods[existingIdx].enabled : true,
          blobSha256: "f".repeat(64),
          bytes: hasShapeMasks ? 42_000 : 38_000,
          filesCount: hasShapeMasks ? 3 : 1,
          originalName: "execs-hpbars.vpk",
          installedAt: Math.floor(Date.now() / 1000),
          slot: 1,
          pakName: "pak01_dir.vpk",
          clientMismatch: false,
          conflictCount: 0,
        };
        if (existingIdx >= 0) {
          profile.mods[existingIdx] = record;
        } else {
          profile.mods = [record, ...profile.mods];
        }
      } else if (existingIdx >= 0) {
        profile.mods = profile.mods.filter((m) => m.id !== modId);
      }
      profile.addonsEnabled = profile.mods.some((m) => m.enabled);
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async setDeadlockCrosshairConfig(config: DeadlockCrosshairConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.crosshair = cloneDeadlockCrosshairConfig(config);
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async setDeadlockGameplayConfig(config: DeadlockGameplayConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.gameplay = cloneDeadlockGameplayConfig(config);
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async setDeadlockBindsConfig(config: DeadlockBindsConfig, profileId: string) {
      refuseIfDeadlockRunningInPreview();
      const { profile } = deadlockProfileForChange(profileId);
      profile.binds = cloneDeadlockBindsConfig(config);
      profile.updatedAt = Date.now();
      return recomputeDeadlockProfile(profile, deadlockConfirmed?.clientVersion);
    },
    async detectDeadlockExternalManagers(): Promise<DetectedDeadlockManager[]> {
      return [
        {
          kind: "deadlockModManager",
          name: "Deadlock Mod Manager",
          rootPath: "/home/user/.local/share/dev.stormix.deadlock-mod-manager",
          summary: "3 mods · 2 profiles",
          profileCount: 2,
          modCount: 3,
        },
        {
          kind: "grimoire",
          name: "Grimoire",
          rootPath: "/home/user/.config/grimoire",
          summary: "2 mods · 1 profile",
          profileCount: 1,
          modCount: 2,
        },
      ];
    },
    async inspectDeadlockManagerImport(
      kind: DeadlockExternalManagerKind,
      path: string,
    ): Promise<DeadlockSetupImportReview> {
      const isGrimoire = kind === "grimoire";
      return {
        stagingId: `preview-stage-${kind}`,
        sourceKind: isGrimoire ? "grimoire" : "deadlockModManager",
        sourceLabel: `${isGrimoire ? "Grimoire" : "Deadlock Mod Manager"} (${path})`,
        suggestedProfileName: isGrimoire ? "Grimoire Ranked" : "DMM Main",
        profiles: isGrimoire
          ? [
              {
                key: "grimoire-ranked",
                name: "Grimoire Ranked",
                active: true,
                modKeys: ["hud-clean", "audio-crisp"],
                modEnabled: { "hud-clean": true, "audio-crisp": true },
                autoexecCommands: ["fps_max 240", "con_enable 1"],
              },
            ]
          : [
              {
                key: "dmm-main",
                name: "DMM Main",
                active: true,
                modKeys: ["hud-clean", "audio-crisp", "skin-haze"],
                modEnabled: { "hud-clean": true, "audio-crisp": true, "skin-haze": false },
              },
              {
                key: "dmm-scrims",
                name: "DMM Scrims",
                active: false,
                modKeys: ["hud-clean"],
                modEnabled: { "hud-clean": true },
              },
            ],
        selectedProfileKey: isGrimoire ? "grimoire-ranked" : "dmm-main",
        mods: [
          {
            key: "hud-clean",
            name: "Clean Lane HUD",
            author: "LaneCraft",
            category: "UI",
            enabled: true,
            order: 0,
            status: "local",
            fileName: "pak01_dir.vpk",
            bytes: 3_420_000,
          },
          {
            key: "audio-crisp",
            name: "Crisp Parry Audio",
            author: "SoundLab",
            category: "Audio",
            enabled: true,
            order: 1,
            status: "local",
            fileName: "pak02_dir.vpk",
            bytes: 1_180_000,
          },
          ...(isGrimoire
            ? []
            : [
                {
                  key: "skin-haze",
                  name: "Noir Haze Retexture",
                  author: "ShadeMod",
                  category: "Skins",
                  enabled: false,
                  order: 2,
                  status: "gameBananaExact" as const,
                  fileName: "noir_haze_v2.zip",
                  bytes: 8_940_000,
                  gamebanana: {
                    submissionId: 551900,
                    section: "mod",
                    fileId: 882211,
                    resolvedFileId: 882211,
                    resolvedFileName: "noir_haze_v2.zip",
                    pageUrl: "https://gamebanana.com/mods/551900",
                  },
                },
              ]),
        ],
        crosshair: {
          ...stockDeadlockCrosshairConfig(),
          enabled: true,
          pipWidth: 2,
          pipHeight: 10,
          pipGap: 2,
          color: "#00FF80",
        },
        cfgFiles: isGrimoire
          ? [
              {
                path: "autoexec.cfg",
                text: "fps_max 240\ncon_enable 1\n",
                lineCount: 2,
              },
            ]
          : [],
        warnings: [],
      };
    },
    async pickDeadlockSetupImportDialog(
      mode: "file" | "folder",
    ): Promise<DeadlockSetupImportReview | null> {
      return {
        stagingId: `preview-stage-${mode}`,
        sourceKind: mode === "folder" ? "communitySetup" : "modInterchange",
        sourceLabel:
          mode === "folder" ? "community-ranked-pack" : "mod-interchange.json (Grimoire)",
        suggestedProfileName: mode === "folder" ? "Community Ranked" : "Imported Setup",
        mods: [
          {
            key: "pack-1",
            name: "Low Clutter Particles",
            enabled: true,
            order: 0,
            status: "local",
            fileName: "pak01_dir.vpk",
            bytes: 2_610_000,
          },
          {
            key: "pack-2",
            name: "Clear Soul Orb Audio",
            enabled: true,
            order: 1,
            status: "local",
            fileName: "pak02_dir.vpk",
            bytes: 890_000,
          },
        ],
        crosshair: {
          ...stockDeadlockCrosshairConfig(),
          enabled: true,
          pipWidth: 3,
          pipHeight: 12,
          color: "#00FFFF",
        },
        gameplay: {
          ...emptyDeadlockGameplayConfig(),
          mouseSensitivity: 1.45,
          cameraFov: 84,
        },
        binds: {
          ...emptyDeadlockBindsConfig(),
          actions: { Ability1: { key: "Q" } },
        },
        cfgFiles: [
          {
            path: "autoexec.cfg",
            text: "fps_max 240\n",
            lineCount: 1,
          },
        ],
        warnings: [],
      };
    },
    async inspectDeadlockShareCode(code: string): Promise<DeadlockSetupImportReview> {
      const trimmed = code.trim();
      if (!trimmed.toLowerCase().startsWith("mp1:") && !trimmed.startsWith("{")) {
        throw new BridgeError("Share code must start with 'mp1:'.", "InvalidShareCode");
      }
      return {
        stagingId: "preview-stage-mp1",
        sourceKind: "portableProfile",
        sourceLabel: "Portable mp1 share code",
        suggestedProfileName: "Grimoire Share",
        mods: [
          {
            key: "mp1-0",
            name: "Clean Lane HUD",
            author: "LaneCraft",
            category: "UI",
            enabled: true,
            order: 0,
            status: "gameBananaExact",
            fileName: "clean_lane_hud.zip",
            bytes: 3_120_000,
            gamebanana: {
              submissionId: 551234,
              section: "mod",
              fileId: 998877,
              resolvedFileId: 998877,
              resolvedFileName: "clean_lane_hud.zip",
              pageUrl: "https://gamebanana.com/mods/551234",
            },
          },
          {
            key: "mp1-1",
            name: "Crisp Hit Sounds",
            category: "Audio",
            enabled: true,
            order: 1,
            status: "gameBananaUpgraded",
            fileName: "crisp_hits_v3.zip",
            bytes: 1_050_000,
            note: "Original upload unavailable; matched latest file 'crisp_hits_v3.zip'.",
            gamebanana: {
              submissionId: 551299,
              section: "sound",
              fileId: 112200,
              resolvedFileId: 112299,
              resolvedFileName: "crisp_hits_v3.zip",
              pageUrl: "https://gamebanana.com/sounds/551299",
            },
          },
        ],
        crosshair: {
          ...stockDeadlockCrosshairConfig(),
          enabled: true,
          pipGap: 2,
          pipHeight: 10,
          color: "#00FF80",
        },
        cfgFiles: [
          {
            path: "autoexec.cfg",
            text: "fps_max 240\ncon_enable 1\n",
            lineCount: 2,
          },
        ],
        warnings: [],
      };
    },
    async discardDeadlockSetupImport(_stagingId: string): Promise<void> {},
    async applyDeadlockSetupImport(
      selection: DeadlockSetupImportSelection,
      profileId: string | null,
    ): Promise<DeadlockSetupImportResult> {
      refuseIfDeadlockRunningInPreview();
      let targetProfile: (typeof deadlockProfiles)[number];
      if (selection.target.kind === "createNew") {
        if (selection.target.activate) refuseOtherDeadlockProfile(profileId);
        const now = Date.now();
        const id = `dl-import-${now}`;
        targetProfile = {
          id,
          name: selection.target.name,
          gameinfoMode: "stock_managed",
          gameinfoPgi: deadlockLivePgiVersion,
          gameinfo: gameinfoOf("game"),
          addonsEnabled: selection.enabledModKeys.length > 0,
          launchOptions: "",
          mods: [],
          cfgFiles: [],
          performance: {
            preset: "stock",
            overrides: {},
            extraConvars: {},
            mods: {
              soundUpdateCap: false,
              particlePruning: "off",
              brighterLighting: false,
              lowDetailMap: false,
            },
          },
          hitsounds: emptyHitsoundConfig(),
          hpBars: stockHpBarConfig(),
          crosshair: stockDeadlockCrosshairConfig(),
          gameplay: emptyDeadlockGameplayConfig(),
          binds: emptyDeadlockBindsConfig(),
          deadVideoKeys: [],
          createdAt: now,
          updatedAt: now,
        };
        deadlockProfiles.push(targetProfile);
        if (selection.target.activate) {
          activeDeadlockProfileId = id;
        }
      } else {
        targetProfile = deadlockProfileForChange(profileId).profile;
      }

      const enabledSet = new Set(selection.enabledModKeys);
      for (const [idx, key] of selection.selectedModKeys.entries()) {
        targetProfile.mods.push({
          id: `imp-${key}-${idx}`,
          name: key,
          source: { kind: "local", fileName: `${key}.vpk` },
          enabled: enabledSet.has(key),
          blobSha256: `sha-${key}`,
          bytes: 1_500_000,
          filesCount: 12,
          originalName: `${key}.vpk`,
          installedAt: Math.floor(Date.now() / 1000),
          slot: null,
          pakName: null,
          clientMismatch: false,
          conflictCount: 0,
        });
      }
      if (selection.importCrosshair && selection.crosshairOverride) {
        targetProfile.crosshair = cloneDeadlockCrosshairConfig(selection.crosshairOverride);
      }
      targetProfile.addonsEnabled = targetProfile.mods.some((m) => m.enabled);
      targetProfile.updatedAt = Date.now();

      const appliedSections: string[] = [];
      if (selection.selectedModKeys.length > 0) {
        appliedSections.push(`Mods (${selection.selectedModKeys.length})`);
      }
      if (selection.importCrosshair) appliedSections.push("Crosshair");
      if (selection.importPerf) appliedSections.push("Performance");
      if (selection.importGameplay) appliedSections.push("Gameplay");
      if (selection.importBinds) appliedSections.push("Binds");
      if (selection.selectedCfgPaths.length > 0) {
        appliedSections.push(`Config files (${selection.selectedCfgPaths.length})`);
      }

      return {
        library: buildDeadlockLibrary(),
        detail: recomputeDeadlockProfile(targetProfile, deadlockConfirmed?.clientVersion),
        importedMods: selection.selectedModKeys.length,
        downloadedMods: 0,
        skippedMods: [],
        appliedSections,
      };
    },
    async onDeadlockSetupImportProgress(
      _handler: (progress: DeadlockSetupImportProgress) => void,
    ): Promise<() => void> {
      return () => {};
    },

    // --- library ------------------------------------------------------------
    async getProfileLibrary() {
      return library ?? emptyLibrary(BROWSED.path, true);
    },
    async runAutomaticTidyUp() {
      return state === "tidy-up" ? PREVIEW_TIDY_REPORT : null;
    },
    async tidyUpAgain() {
      if (previewLocked(state)) throw new BridgeError("Close TF2 first.", "GameRunning");
      return { ...PREVIEW_TIDY_REPORT, soundCachesRemoved: [], hudBackupsMoved: [], movedBytes: 0 };
    },
    async reviewSettingsCopy(_scope: SettingsCopyScope) {
      return (library?.profiles ?? [])
        .filter((profile) => profile.id !== library?.activeProfileId)
        .map((profile, index) => ({
          id: profile.id,
          name: profile.name,
          changes: index % 2 === 0,
        }));
    },
    async copySettingsToProfiles(_scope: SettingsCopyScope, targets: string[]) {
      if (previewLocked(state)) throw new BridgeError("Close TF2 first.", "GameRunning");
      return targets;
    },
    async reviewLibraryMove() {
      if (!library?.rootMismatch) return null;
      return {
        libraryRoot: library.tf2Root ?? PREVIEW_MISSING_ROOT,
        profileCount: 2,
        blockedReason: null,
      };
    },
    async moveLibraryToInstall() {
      if (previewLocked(state)) throw new BridgeError("Close TF2 first.", "GameRunning");
      library = previewSavedLibrary(library?.confirmedRoot ?? PREVIEW_MISSING_ROOT);
      return library;
    },
    async initProfileLibrary() {
      library = { ...(library ?? emptyLibrary(BROWSED.path, true)), initialized: true };
      return library;
    },
    async saveCurrentAs(name: string) {
      return addProfile(name, library?.activeProfileId === null);
    },
    async renameProfile(id: string, name: string) {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before renaming a profile.", "GameRunning");
      const trimmed = name.trim();
      if (profileNameProblem(trimmed))
        throw new BridgeError("Give the profile a name.", "InvalidName");
      if (!library?.profiles.some((profile) => profile.id === id)) {
        throw new BridgeError("This profile is no longer in the library.", "UnknownProfile");
      }
      library = {
        ...library,
        profiles: library.profiles.map((profile) =>
          profile.id === id ? { ...profile, name: trimmed } : profile,
        ),
      };
      return library;
    },
    async duplicateProfile(id: string, name: string) {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before duplicating a profile.", "GameRunning");
      if (profileNameProblem(name))
        throw new BridgeError("Give the profile a name.", "InvalidName");
      if (!library?.profiles.some((profile) => profile.id === id)) {
        throw new BridgeError("This profile is no longer in the library.", "UnknownProfile");
      }
      return addProfile(name.trim(), false);
    },
    async deleteProfile(id, keepInstalled) {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before deleting a profile.", "GameRunning");
      if (!library?.profiles.some((profile) => profile.id === id)) {
        throw new BridgeError("This profile is no longer in the library.", "ProfileMissing");
      }
      if (library.activeProfileId === id && !keepInstalled) {
        throw new BridgeError(
          "Switch to another profile or keep the installed setup before deleting this profile.",
          "ActiveProfile",
        );
      }
      library = {
        ...library,
        activeProfileId: library.activeProfileId === id ? null : library.activeProfileId,
        profiles: library.profiles.filter((profile) => profile.id !== id),
      };
      return library;
    },
    async listRestorePoints() {
      return { points: [...restorePoints], keepPerProfile: restorePointKeep };
    },
    async createRestorePoint(profileId, label) {
      const profile = library?.profiles.find((entry) => entry.id === profileId);
      if (!profile) throw new BridgeError("That profile is not in the library.", "Unknown");
      const point = {
        id: `${Math.max(0, ...restorePoints.map((point) => Number(point.id))) + 1}`.padStart(
          32,
          "0",
        ),
        profileId,
        profileName: profile.name,
        ...(label ? { label } : {}),
        createdAt: Date.now(),
        bytes: 48_213_004,
      };
      restorePoints.unshift(point);
      return point;
    },
    async deleteRestorePoint(id) {
      restorePoints = restorePoints.filter((point) => point.id !== id);
      return { points: [...restorePoints], keepPerProfile: restorePointKeep };
    },
    async setRestorePointRetention(keep) {
      restorePointKeep = keep;
      return { points: [...restorePoints], keepPerProfile: restorePointKeep };
    },
    async compareRestorePoint(id) {
      const point = restorePoints.find((entry) => entry.id === id);
      if (!point) throw new BridgeError("That restore point no longer exists.", "Io");
      return {
        fromId: point.profileId,
        fromName: point.profileName,
        toId: point.id,
        toName: "Restore point",
        revision: `preview:${point.id}`,
        launchOptions: null,
        hud: { from: "toonhud", to: "flawhud" },
        hitSound: null,
        killSound: null,
        packs: { added: ["flawhud"], removed: ["toonhud"], changed: [] },
        cfgFiles: { added: [], removed: [], changed: [] },
        configCfgChanged: false,
        values: [{ name: "fov_desired", from: "75", to: "90" }],
        valuesTruncated: false,
        casual: { added: [], removed: [], changed: [] },
        blocked: null,
      };
    },
    async restoreRestorePoint(id, name) {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before restoring a profile.", "GameRunning");
      const point = restorePoints.find((entry) => entry.id === id);
      if (!point || !library) throw new BridgeError("That restore point no longer exists.", "Io");
      library = {
        ...library,
        profiles: [
          ...library.profiles,
          {
            id: `restored-${library.profiles.length + 1}`,
            name,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      };
      return library;
    },
    async compareProfileSwitch(targetId) {
      const target = library?.profiles.find((profile) => profile.id === targetId);
      const active = library?.profiles.find((profile) => profile.id === library?.activeProfileId);
      if (!target || !active)
        throw new BridgeError("Save or switch to a profile first.", "Unknown");
      return {
        fromId: active.id,
        fromName: active.name,
        toId: target.id,
        toName: target.name,
        revision: `preview:${active.id}:${target.id}`,
        launchOptions: { from: "-novid", to: "-novid -high" },
        hud: { from: "flawhud", to: null },
        hitSound: null,
        killSound: null,
        packs: { added: ["execs-viewmodels.vpk"], removed: ["flawhud"], changed: [] },
        cfgFiles: { added: [], removed: [], changed: ["tf/cfg/overrides/execs_gameplay.cfg"] },
        configCfgChanged: true,
        values: [
          { name: "fov_desired", from: "90", to: "75" },
          { name: "bind mouse4", from: "+jump", to: null },
        ],
        valuesTruncated: false,
        casual: { added: ["Flat Textures v1"], removed: [], changed: [] },
        blocked: null,
      };
    },
    async getUninstallInfo() {
      return {
        install: {
          kind: "windowsInstaller" as const,
          uninstaller: "C:/Users/user/AppData/Local/execs/uninstall.exe",
        },
        dataDirectory: "/home/user/.local/share/execs",
        casual: {
          patchedFiles: modsPayload.status?.patchedFiles?.length ?? 0,
          gameinfoBypassed: modsPayload.status?.gameinfoBypassed ?? false,
        },
      };
    },
    async uninstallExecs() {
      throw new BridgeError("Uninstall is not available in the browser preview.", "PreviewOnly");
    },
    async getAppSettings() {
      return {
        preferences: { ...appPreferences },
        dataDirectory: "/home/user/.local/share/execs",
        activeGame,
      };
    },
    async getStorageUsage() {
      const groups = [
        {
          id: "profiles" as const,
          bytes: 299_880_431,
          files: 5321,
          unreadable: 0,
          clearable: false,
        },
        {
          id: "downloads" as const,
          bytes: previewDownloadBytes,
          files: 64,
          unreadable: 0,
          clearable: true,
        },
        {
          id: "retired" as const,
          bytes: previewRetiredBytes,
          files: 188,
          unreadable: 0,
          clearable: true,
        },
        { id: "logs" as const, bytes: 4_210, files: 1, unreadable: 0, clearable: false },
        { id: "protected" as const, bytes: 81_537_537, files: 6, unreadable: 0, clearable: false },
        { id: "other" as const, bytes: 172, files: 1, unreadable: 0, clearable: false },
      ];
      return {
        groups,
        totalBytes: groups.reduce((sum, group) => sum + group.bytes, 0),
        clearableBytes: previewDownloadBytes + previewRetiredBytes,
        partial: false,
      };
    },
    async clearDownloadCaches() {
      const freedBytes = previewDownloadBytes + previewRetiredBytes;
      previewDownloadBytes = 0;
      previewRetiredBytes = 0;
      hudPreviews = [];
      return { freedBytes, failed: [] };
    },
    async packPictures(keys) {
      return keys.map((key) => previewPackPictures.get(key) ?? null);
    },
    async savePackPicture(key, picture) {
      previewPackPictures.set(key, picture);
    },
    async getHudBackups() {
      return { backups: previewHudBackups.map((backup) => ({ ...backup })), unreadable: [] };
    },
    async restoreHudBackup(id, revision) {
      if (!previewHudBackups.some((backup) => backup.id === id && backup.revision === revision))
        throw new BridgeError("This copy changed. Refresh and try again.", "BackupChanged");
      return "/home/user/Documents/hud-recovery-preview";
    },
    async deleteHudBackup(id, revision) {
      if (!previewHudBackups.some((backup) => backup.id === id && backup.revision === revision))
        throw new BridgeError("This copy changed. Refresh and try again.", "BackupChanged");
      previewHudBackups = previewHudBackups.filter((backup) => backup.id !== id);
    },
    async getReplacedHud() {
      if (hudReplaced?.profile !== requireDetail().id)
        throw new BridgeError("Undo can't bring back the HUD you had.", "ReplacedHudUnknown");
      return hudReplaced.hud;
    },
    async installHudBackup(id, revision, was) {
      if (!previewHudBackups.some((backup) => backup.id === id))
        throw new BridgeError("This kept copy was deleted.", "HudCopyGone");
      const copy = previewHudBackups.find(
        (backup) => backup.id === id && backup.revision === revision,
      );
      if (!copy)
        throw new BridgeError("This copy changed. Refresh and try again.", "BackupChanged");
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before changing the HUD.", "GameRunning");
      await new Promise((resolve) => setTimeout(resolve, 600));
      keepPreviewHud();
      await api.matchHudCatalog(copy.name);
      const { installed } = hudState;
      if (installed) {
        const options = was?.hud.id === installed.id ? was.hud.options : installed.options;
        hudState = { ...hudState, installed: { ...installed, options } };
        hudPutBack = { id, hud: hudKey({ ...installed, options }) };
      }
      return requireDetail();
    },
    async getHudOwnership(profileId) {
      const folder = hudState.installed?.id ?? null;
      if (hudOwnershipPending)
        return {
          profileId,
          selectedHud: "rayshud",
          candidates: [
            { folder: "rayshud", source: "profile" as const, files: 120 },
            { folder: "toonhud", source: "live" as const, files: 184 },
          ],
          fingerprint: `preview:${profileId}:review`,
          reviewRequired: true,
          managedOptionFiles: ["tf/cfg/overrides/execs_hud_crosshair.cfg"],
          resetOptions: false,
        };
      return {
        profileId,
        selectedHud: folder,
        candidates: folder ? [{ folder, source: "profile" as const, files: 42 }] : [],
        fingerprint: `preview:${profileId}:${folder ?? "none"}`,
        reviewRequired: false,
        managedOptionFiles: [],
        resetOptions: false,
      };
    },
    async selectProfileHud(profileId, hudFolder, expectedFingerprint) {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before changing the selected HUD.", "GameRunning");
      if (hudOwnershipPending) {
        if (
          expectedFingerprint !== `preview:${profileId}:review` ||
          !["rayshud", "toonhud"].includes(hudFolder)
        )
          throw new BridgeError("The HUD files changed. Review them again.", "HudReviewStale");
        hudOwnershipPending = false;
        hudState = { ...hudState, installed: { id: hudFolder, source: "local", options: {} } };
        return { ...requireDetail(), id: profileId };
      }
      const folder = hudState.installed?.id ?? null;
      if (
        expectedFingerprint !== `preview:${profileId}:${folder ?? "none"}` ||
        hudFolder !== folder
      )
        throw new BridgeError("The HUD files changed. Review them again.", "HudReviewStale");
      return { ...requireDetail(), id: profileId };
    },
    async setAppPreferences(preferences) {
      if (failNextAppPreferenceSave) {
        failNextAppPreferenceSave = false;
        throw new BridgeError(
          "Could not save app settings (preview failure). Retry to try again.",
          "PreviewOnly",
        );
      }
      appPreferences = { ...preferences };
      return {
        preferences: { ...appPreferences },
        dataDirectory: "/home/user/.local/share/execs",
        activeGame,
      };
    },
    async setActiveGame(game: GameId) {
      activeGame = game;
      return {
        preferences: { ...appPreferences },
        dataDirectory: "/home/user/.local/share/execs",
        activeGame,
      };
    },
    async absorbOwned() {
      if (hudOwnershipPending)
        throw new BridgeError(
          "More than one HUD needs review. Choose which HUD this profile should use.",
          "HudLiveReviewRequired",
        );
      return { ...packChangesLeft(), configCfgAbsorbed: false, repaired: [] };
    },
    async resolvePackChanges(request) {
      if (
        request.profileId !== library?.activeProfileId ||
        request.fingerprint !== "preview-pack-review"
      ) {
        throw new BridgeError("Custom files changed. Choose again.", "StalePackReview");
      }
      for (const { pack } of request.decisions) answeredPacks.add(pack);
      return packChangesLeft();
    },
    async reopenPackChange(_profileId, pack) {
      answeredPacks.delete(pack);
      return packChangesLeft();
    },
    async absorbPacks() {
      return library ?? emptyLibrary(BROWSED.path, true);
    },
    async switchProfile(id: string) {
      emitSwitchSteps();
      if (library?.activeProfileId) savedMods.set(library.activeProfileId, mods);
      mods = savedMods.get(id) ?? [];
      library = { ...(library ?? emptyLibrary(BROWSED.path, true)), activeProfileId: id };
      return library;
    },
    async reviewRetiredCasualProfile() {
      throw new BridgeError(
        "No unavailable saved library choices in preview data.",
        "NoLegacyCasualChoices",
      );
    },
    async clearRetiredCasualProfile() {
      throw new BridgeError(
        "No unavailable saved library choices in preview data.",
        "NoLegacyCasualChoices",
      );
    },
    async onSwitchProgress(handler: (progress: SwitchProgress) => void) {
      progressHandler = handler;
      return () => {
        progressHandler = null;
      };
    },
    async exportProfile() {
      return null;
    },
    async inspectProfileExport() {
      return {
        revision: "preview-export-review",
        credentialLocations: ["tf/cfg/config.cfg:8"],
        customPacks: [{ path: "tf/custom/example.vpk", fileCount: 1, kind: "other" }],
      };
    },
    async onProfileImportReading(handler) {
      importReadingHandler = handler;
      return () => {
        importReadingHandler = null;
      };
    },
    async onGameBananaInstallProgress(handler: (progress: GameBananaInstallProgress) => void) {
      installProgressHandlers.add(handler);
      return () => {
        installProgressHandlers.delete(handler);
      };
    },
    async cancelGameBananaDownload(id, fileId, section: GameBananaSection = "mod") {
      cancelPreviewDownload(`${section}/${id}/${fileId}`);
    },
    async cancelDeadlockDownload(id, fileId, section: GameBananaSection = "mod") {
      cancelPreviewDownload(`deadlock/${section}/${id}/${fileId}`);
    },
    async cancelHudDownload(id) {
      cancelPreviewDownload(`hud/${id}`);
    },
    async importProfile() {
      importReadingHandler?.();
      await new Promise((resolve) => setTimeout(resolve, 900));
      return {
        token: "preview-import",
        name: "bunstiecfgcustom",
        files: 236,
        skippedFiles: 16,
        creator: true,
        notes: [],
        huds: state === "profile-import-huds" ? ["rayshud", "toonhud"] : [],
        selectedHud: state === "profile-import-huds" ? "rayshud" : null,
        warnings: [
          "tf/cfg/config.cfg:8 may contain a saved password or remote-console setting. Review it before sharing this profile.",
          "tf/custom/low.vpk/cfg/comfig/comfig.cfg contains 'alias kill'.",
          "tf/cfg/overrides/autoexec.cfg contains 'sv_cheats'.",
        ],
      };
    },
    async confirmProfileImport() {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      return addProfile("bunstiecfgcustom", false);
    },
    async cancelProfileImport() {},
    async planCustomFolderRepair(id) {
      return (
        library?.profiles.find((profile) => profile.id === id)?.unsafeCustomFolders ?? []
      ).map((from) => ({ from, to: `custom-${from.toLowerCase()}` }));
    },
    async repairCustomFolders(id) {
      library = {
        ...(library ?? emptyLibrary(BROWSED.path, true)),
        profiles: (library?.profiles ?? []).map((profile) =>
          profile.id === id ? { ...profile, unsafeCustomFolders: [] } : profile,
        ),
      };
      return library;
    },

    // --- first run ----------------------------------------------------------
    async classifyFirstRun() {
      return {
        kind: previewFirstRunKind(state) ?? "existing",
        reasons: previewFirstRunReasons(state).length
          ? previewFirstRunReasons(state)
          : previewFirstRunReasons("library"),
      };
    },
    async applyUnusedWizard(spec) {
      emitSwitchSteps();
      return addProfile(spec.name, true);
    },
    async createFreshProfile(spec, _startFrom, switchAfter = true) {
      if (switchAfter) emitSwitchSteps();
      return addProfile(spec.name, switchAfter);
    },

    // --- profile files ------------------------------------------------------
    async getActiveProfileDetail() {
      if (state === "home") await loadScene();
      return detail();
    },
    async getFilesContext() {
      return filesContext();
    },
    async readProfileFile(path: string) {
      if (!editorPathFits(path)) {
        throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
      }
      const found = files.find((file) => file.path === path);
      if (!found) {
        throw notInPreview(`Reading ${path}`);
      }
      if (editorTextBytes(found.text) === null) {
        throw new BridgeError("That cfg is larger than the 1 MiB editor limit.", "FileTooLarge");
      }
      const hash = sourceHash(found.text);
      return {
        path,
        text: found.text,
        sha256: hash,
        binary: false,
        source: { ...filesContext(), sha256: hash, librarySha256: hash },
      };
    },
    async writeOwnedFile(path: string, text: string, expected: FilesSource) {
      if (previewLocked(state)) throw new BridgeError("Close TF2 before saving.", "GameRunning");
      const context = filesContext();
      if (context.profileId !== expected.profileId)
        throw new BridgeError("The active profile changed.", "ProfileChanged");
      if (context.root !== expected.root)
        throw new BridgeError("The TF2 folder changed.", "RootChanged");
      if (context.layer !== expected.layer)
        throw new BridgeError("The cfg loader changed.", "CfgLayerChanged");
      if (!editorPathFits(path)) {
        throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
      }
      if (editorTextBytes(text) === null) {
        throw new BridgeError("That cfg is larger than the 1 MiB editor limit.", "FileTooLarge");
      }
      const current = files.find((file) => file.path === path);
      const hash = current ? sourceHash(current.text) : null;
      if (
        hash !== expected.sha256 ||
        hash !== expected.librarySha256 ||
        files.some((file) => file.path.toLowerCase() === path.toLowerCase() && file.path !== path)
      ) {
        throw new BridgeError(
          "This cfg changed outside your draft. Review the current file before saving.",
          "FileConflict",
        );
      }
      if (
        !path.startsWith("tf/cfg/") ||
        !path.endsWith(".cfg") ||
        path
          .split("/")
          .some(
            (part) => !part || part === "." || part === ".." || part.toLowerCase() === "user",
          ) ||
        (!current && !isNewCfgPath(path, context.layer))
      ) {
        throw new BridgeError("That cfg destination is not allowed.", "ForbiddenPath");
      }
      upsert(path, text);
      return requireDetail();
    },

    async writeManagedCfg(path, text, expectedProfileId, scope) {
      const current = requireDetail();
      if (current.id !== expectedProfileId) {
        throw new BridgeError(
          "The active profile changed before saving. Try again.",
          "ProfileChanged",
        );
      }
      const prefix = current.layer === "comfig" ? "tf/cfg/overrides/" : "tf/cfg/";
      const stems = ["execs_binds", "execs_gameplay"] as const;
      if (!stems.some((stem) => path === `${prefix}${stem}.cfg`)) {
        throw new BridgeError("That managed cfg path is not allowed.", "ForbiddenPath");
      }
      if (editorTextBytes(text) === null) {
        throw new BridgeError("That cfg is larger than the 1 MiB editor limit.", "FileTooLarge");
      }
      const autoPath = `${prefix}autoexec.cfg`;
      let auto = files.find((file) => file.path === autoPath)?.text ?? "";
      for (const stem of stems) {
        const sibling = `${prefix}${stem}.cfg`;
        if (sibling === path || files.some((file) => file.path === sibling)) {
          auto = ensureAutoexecExecLine(auto, stem, current.layer);
        }
      }
      if (scope) {
        if (path !== `${prefix}execs_gameplay.cfg`) {
          throw new BridgeError("That managed cfg scope is not allowed.", "InvalidPath");
        }
        const latest = files.find((file) => file.path === path)?.text ?? "";
        const values = Object.entries(parseCvarMap(text)).filter(
          ([name]) => name in defaultGameplay() && managedCfgScopeOf(name) === scope,
        );
        const others = latest
          .split("\n")
          .filter((line) => managedCfgScopeOf(line.trim().split(/\s/, 1)[0]) !== scope)
          .join("\n")
          .trimEnd();
        text = `${others}\n${values.map(([name, value]) => `${name} ${JSON.stringify(value)}`).join("\n")}\n`;
      }
      upsert(path, text);
      upsert(autoPath, auto);
      return requireDetail();
    },

    // --- comfig -------------------------------------------------------------
    async getComfigState() {
      return comfig;
    },
    async checkComfigRelease() {
      return "9.100.1";
    },
    async setComfigPreset(preset) {
      comfig = { ...comfig, preset };
      return requireDetail();
    },
    async setComfigModules(modules) {
      comfig = { ...comfig, modules };
      return requireDetail();
    },
    async setComfigAddons(addons: OfficialAddon[]) {
      comfig = { ...comfig, addons };
      return requireDetail();
    },
    async moveToComfig(preset) {
      return previewComfigMove(preset);
    },
    async leaveComfig() {
      return previewComfigMove(null);
    },
    async undoComfigMove(move) {
      const before = comfigBefore.get(move.restorePoint.id);
      if (!restorePoints.some((point) => point.id === move.restorePoint.id))
        throw new BridgeError("That restore point no longer exists.", "Io");
      if (!before || move.revision !== comfigRevision())
        throw new BridgeError(
          `This profile changed since. The restore point “${move.restorePoint.label}” still has it.`,
          "ProfileChanged",
        );
      ({ files, comfig, launchOptions } = before);
      return requireDetail();
    },
    async updateComfigVpks() {
      return requireDetail();
    },
    async importComfigCustom(): Promise<ProfileDetail | null> {
      comfig = { ...comfig, hasComfigCustom: true };
      return requireDetail();
    },

    // --- launch -------------------------------------------------------------
    async recommendedLaunchOptions() {
      return recommendedLaunchOptions();
    },
    async getProfileLaunchOptions() {
      return launchOptions;
    },
    async getLaunchSyncStatus() {
      // Preview data: Steam still has the options from before the last switch.
      const steamOptions = steamLaunchOptions;
      return {
        profileOptions: launchOptions,
        reviewToken: `preview:${launchOptions}:${steamLaunchOptions}`,
        steamOptions,
        inSync: launchOptions === steamOptions,
        steamRunning: true,
      };
    },
    async setProfileLaunchOptions(
      options: string,
      _id?: string,
      reviewToken?: string,
      adoptSteam = false,
    ) {
      if (reviewToken && reviewToken !== `preview:${launchOptions}:${steamLaunchOptions}`)
        throw new Error("Launch options changed. Review again.");
      launchOptions = adoptSteam ? steamLaunchOptions : options;
      if (reviewToken && !adoptSteam) steamLaunchOptions = options;
      return {
        launchOptions,
        steamWrite: reviewToken ? ("written" as const) : ("not_requested" as const),
      };
    },

    // --- HUD ----------------------------------------------------------------
    async getHudCatalog() {
      return { entries: hudCatalog, warning: null };
    },
    async getHudState() {
      const installed = hudState.installed?.id;
      const entry = hudCatalog.find(({ id }) => id === installed);
      return { ...hudState, installedName: entry?.name, profileId: requireDetail().id };
    },
    async getHudAlbum(_id, _refresh = false) {
      return [];
    },
    async getHudStats() {
      if (state === "settings-hud-browser")
        return { stats: PREVIEW_HUD_BROWSER_STATS, warning: null };
      return {
        stats: {
          rayshud: { updated: "2026-01-11", downloads: 398380, views: 1168295 },
          toonhud: { updated: "2024-03-02" },
        },
        warning: null,
      };
    },
    async onHudInstallProgress(handler: (progress: HudInstallProgress) => void) {
      hudProgressHandler = handler;
      return () => {
        hudProgressHandler = null;
      };
    },
    async previewHud(id) {
      dropHudLook(id);
      const known = hudPreviews.find((preview) => preview.id === id);
      if (known) {
        hudPreviews = [known, ...hudPreviews.filter((preview) => preview.id !== id)];
        return { ...known };
      }
      const entry = hudCatalog.find((candidate) => candidate.id === id);
      if (!entry) throw new BridgeError(`hud-db has no HUD named ${id}.`);
      if (entry.install === "none")
        throw new BridgeError(
          "This HUD can't be downloaded here. Get it from its page, then import it.",
          "HudNoDownload",
        );
      if (hudLook) return hudLook.done;
      const look = { id, done: loadHudLook(id) };
      hudLook = look;
      try {
        return await look.done;
      } finally {
        if (hudLook === look) hudLook = null;
      }
    },
    async listHudPreviews() {
      return hudPreviews.map((preview) => ({ ...preview }));
    },
    async installHud(id: string) {
      await previewHudStages(id);
      keepPreviewHud();
      await api.matchHudCatalog(id);
      if (hudState.installed)
        hudState = {
          ...hudState,
          installed: { ...hudState.installed, filesSha256: `preview-${id}` },
        };
      return requireDetail();
    },
    async matchHudCatalog(id: string) {
      const entry = hudCatalog.find((item) => item.id === id);
      const supported = schemaSupportedIds().includes(id);
      hudState = {
        installed: { id, hash: entry?.hash ?? null, source: "hudDb", options: {} },
        inferred: false,
        schemaSupported: supported,
        catalogHash: entry?.hash ?? null,
        updateAvailable: false,
      };
      return requireDetail();
    },
    async downloadGameBananaHud(id: number, fileId: number) {
      const listing = previewGameBananaListing(id, "mod");
      const variants = await this.gameBananaDownloadVariants(id, "mod", "hud");
      const file = variants.find((variant) => variant.id === fileId);
      if (listing?.route !== "hud" || !file) throw notInPreview(`Downloading HUD ${id}`);
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before changing the HUD.", "GameRunning");
      await previewGameBananaDownload("mod", id, file);
    },
    async installGameBananaHud(id: number, fileId: number) {
      const listing = previewGameBananaListing(id, "mod");
      if (!listing) throw notInPreview(`Installing HUD ${id}`);
      await this.downloadGameBananaHud(id, fileId);
      previewDownloaded = null;
      // A short pause so the fixture shows the card's install overlay.
      await new Promise((resolve) => setTimeout(resolve, 600));
      keepPreviewHud();
      hudState = {
        installed: { id: hudIdFromName(listing.name), hash: null, source: "local", options: {} },
        inferred: false,
        schemaSupported: false,
        catalogHash: null,
        updateAvailable: false,
      };
      return requireDetail();
    },
    async importHudArchive() {
      throw notInPreview("Importing a HUD archive");
    },
    async importHudFolder() {
      throw notInPreview("Importing a HUD folder");
    },
    async returnToStockHud() {
      if (previewLocked(state))
        throw new BridgeError("Close TF2 before changing the HUD.", "GameRunning");
      keepPreviewHud();
      hudState = { ...hudState, installed: null, updateAvailable: false, inferred: false };
      return requireDetail();
    },
    async updateHud() {
      if (hudState.installed) await previewHudStages(hudState.installed.id);
      keepPreviewHud();
      if (hudState.installed) {
        hudState = {
          ...hudState,
          installed: { ...hudState.installed, hash: hudState.catalogHash },
          updateAvailable: false,
        };
      }
      return requireDetail();
    },
    async getHudSchema(expectedProfileId, expectedHudId) {
      if (requireDetail().id !== expectedProfileId || hudState.installed?.id !== expectedHudId) {
        throw new Error("The installed HUD changed. Reload HUD options.");
      }
      return hudState.schemaSupported ? hudSchema : null;
    },
    async applyHudOptions(options, expectedProfileId, expectedHudId) {
      if (requireDetail().id !== expectedProfileId || hudState.installed?.id !== expectedHudId) {
        throw new Error("The installed HUD changed. Reload HUD options.");
      }
      if (hudState.installed) {
        hudState = { ...hudState, installed: { ...hudState.installed, options } };
      }
      return requireDetail();
    },

    // --- crosshair ----------------------------------------------------------
    async applyCrosshairs(shape, assignments, customRgba, color, library, design, settings) {
      const names = settings?.libraryNames ?? [
        ...new Set([...Object.keys(crosshair?.library ?? {}), ...Object.keys(library ?? {})]),
      ];
      crosshair = {
        id: "preview",
        inactive: false,
        scale: settings?.scale,
        stock: settings?.stock,
        shape,
        // Native records are BTreeMaps: keep the same sorted order here so
        // the preview exercises the same comparisons as the app.
        assignments: Object.fromEntries(
          Object.entries(assignments).sort(([a], [b]) => a.localeCompare(b)),
        ),
        color: color ?? null,
        library: Object.fromEntries(
          [...names]
            .sort()
            .map((name) => [name, library?.[name]?.format ?? crosshair?.library?.[name] ?? "rgba"]),
        ),
        design: design ?? null,
      };
      for (const [name, asset] of Object.entries(library ?? {})) {
        if (asset.format === "rgba")
          crosshairPixels[name] = { width: 64, height: 64, rgba: asset.bytes };
      }
      if (customRgba) crosshairPixels.custom = { width: 64, height: 64, rgba: customRgba };
      const detail = requireDetail();
      const path =
        detail.layer === "comfig"
          ? "tf/cfg/overrides/execs_gameplay.cfg"
          : "tf/cfg/execs_gameplay.cfg";
      const latest = files.find((file) => file.path === path)?.text ?? "";
      const rgb = color
        ? `cl_crosshair_red ${color[0]}\ncl_crosshair_green ${color[1]}\ncl_crosshair_blue ${color[2]}\n`
        : "";
      upsert(
        path,
        `${latest}\ncl_crosshair_file ""\ncl_crosshair_scale ${settings?.scale ?? 32}\n${rgb}`,
      );
      return requireDetail();
    },
    async getPackCrosshairPreviews() {
      return crosshairPixels;
    },
    async getStockCrosshairSprites() {
      if (state === "home") {
        const sprites = await readExportedPictures("crosshair", [
          ...CROSSHAIR_FILES.map((file) => file || "default"),
          CROSSHAIR_SHEET,
        ]);
        if (Object.keys(sprites).length > 0) return sprites;
      }
      throw notInPreview("Stock crosshair sprites");
    },
    // Class emblems come from the user's own TF2 files. Only Home's exported
    // files can have them; everywhere else a class falls back to its name.
    async getClassIcons() {
      return state === "home"
        ? readExportedPictures(
            "class",
            SCENE_CLASSES.map(({ id }) => id),
          )
        : {};
    },
    async getCrosshairContentSources() {
      return { hits: {}, incomplete: [] };
    },
    async getCrosshairSourceStatus() {
      return { state: crosshair ? ("current" as const) : ("none" as const) };
    },
    async removeCrosshairs() {
      crosshair = null;
      return requireDetail();
    },
    async previewCrosshairVtf() {
      throw notInPreview("VTF crosshair previews");
    },
    // Fixture data: a common resolution so the preview can be judged.
    async getGameResolution() {
      return { width: 1920, height: 1080, windowed: false };
    },
    async deactivateCrosshairs(stock) {
      if (crosshair) {
        crosshair = { ...crosshair, inactive: true, ...(stock ? { stock } : {}) };
        const path =
          requireDetail().layer === "comfig"
            ? "tf/cfg/overrides/execs_gameplay.cfg"
            : "tf/cfg/execs_gameplay.cfg";
        const latest = files.find((file) => file.path === path)?.text ?? "";
        upsert(
          path,
          `${latest}\ncl_crosshair_file "${crosshair.stock?.file ?? ""}"\ncl_crosshair_scale ${crosshair.stock?.scale ?? 32}\n`,
        );
      }
      return requireDetail();
    },

    // --- viewmodels ---------------------------------------------------------
    async getViewmodelSourceCatalog() {
      const { PREVIEW_VIEWMODEL_CATALOG } = await import("./preview-viewmodels");
      return PREVIEW_VIEWMODEL_CATALOG;
    },
    async buildSelectedViewmodelPack({ preload, ...recipe }) {
      const buildRecipe = { schema: 1, ...recipe };
      viewmodel = { id: "preview", source: "stockBuilt", preload, options: {}, buildRecipe };
      return requireDetail();
    },
    async importViewmodels(preload: boolean): Promise<ProfileDetail | null> {
      viewmodel = { id: "preview", source: "imported", preload, options: {} };
      return requireDetail();
    },
    async removeViewmodels() {
      viewmodel = null;
      return requireDetail();
    },
    // --- hit and kill sounds ------------------------------------------------
    async hitsoundBytes(pick: HitsoundPick) {
      return buildPreviewHitsoundWav({
        source: { kind: "custom", sha256: "", name: pick.kind },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      });
    },
    async inspectTf2HitsoundWaveform() {
      // Realistic preview waveform: ~65 ms leading silence, sharp ding attack + decay, ~75 ms tail.
      const peaks = Array.from({ length: 64 }, (_, i) => {
        if (i < 10) return 3 + (i % 2);
        if (i > 52) return 2 + (i % 2);
        const rel = (i - 10) / 42;
        const env = Math.exp(-rel * 3.1);
        const ripple = 0.85 + 0.15 * Math.sin(i * 1.9);
        return Math.max(4, Math.min(100, Math.round(98 * env * ripple)));
      });
      return {
        durationMs: 420,
        peaks,
        suggestedTrimStartMs: 63,
        suggestedTrimEndMs: 342,
      };
    },
    async comfigHitsoundIndex() {
      // Real names from comfig.app's list, with ids made up for the preview.
      const names = [
        "Ploop HItsound",
        "Punch Medium SSBB Hitsound",
        "Steel Drum",
        "MGS alert",
        "3D Pinball Space Cadet Bumper",
        "flesh (SotN)",
        "Mario paint Click",
        "bass-stab",
        "Minecraft XP Gain",
        "Bald Head Slap (Hitsound)",
        "Spelunky Sound Effect - Large Money Chime",
        "Among us Hitsound",
        "Perfect",
        "Corehound Attack Hitsound",
        "Balloon Fight Stage Clear",
        "Doom Imp 2",
        "hiss",
        "Fortnite Killsound",
        "Deus Ex scream",
        "OUCH",
        "Another One! Killsound",
        "old hl2 friend join sound",
        "Coins 1",
        'Dota 2 - "Rampage"',
      ];
      return names.map((name, order) => ({
        name,
        hash: order.toString(16).padStart(2, "0").repeat(64),
        kind: order < 16 ? ("hit" as const) : ("kill" as const),
        order,
      }));
    },
    async tf2SoundMods() {
      return hitSoundMods as HitSoundMod[];
    },
    async listStockHitsounds() {
      // Every stock effect is "present" in preview; nothing can play anyway.
      const { STOCK_HITSOUND_EFFECTS } = await import("./hitsound-ui");
      return STOCK_HITSOUND_EFFECTS.flatMap((effect) => [effect.hit, effect.kill]);
    },
    async getHitsoundSources() {
      return { hits: {}, incomplete: [] };
    },
    async pickHitsoundFile() {
      throw notInPreview("Picking a sound file");
    },
    async applyHitsounds(hit: HitsoundSlotChange, kill: HitsoundSlotChange) {
      const next: HitsoundRecord = { ...(hitsound ?? {}) };
      const listed = (file: number, path: string) => {
        const mod = hitSoundEntries(hitSoundMods as HitSoundMod[]).find(
          ({ id }) => id === `gamebanana:${file}:${path}`,
        );
        return { name: mod?.label ?? path, source: "file" as const, from: mod?.id };
      };
      const apply = (slot: "hit" | "kill", change: HitsoundSlotChange) => {
        if (change.change === "install" && change.pick.kind === "community") {
          throw new BridgeError("This sound catalog is no longer offered.", "SourceUnavailable");
        }
        if (
          change.change === "install" &&
          change.pick.kind === "installed" &&
          next[change.pick.slot]?.source === "community"
        ) {
          throw new BridgeError(
            "This saved catalog sound cannot be re-encoded from its original source.",
            "SourceUnavailable",
          );
        }
        if (change.change === "clear") {
          next[slot] = null;
        } else if (change.change === "install") {
          const pick = change.pick;
          const boost = change.boost;
          const trim = { trimStartMs: change.trimStartMs, trimEndMs: change.trimEndMs };
          next[slot] =
            pick.kind === "file"
              ? { name: pick.name, source: "file", token: pick.token, boost, ...trim }
              : pick.kind === "comfig"
                ? { name: pick.name, source: "comfig", hash: pick.hash, boost, ...trim }
                : pick.kind === "gamebanana"
                  ? { ...listed(pick.file, pick.path), boost, ...trim }
                  : next[slot]
                    ? { ...next[slot], boost, ...trim }
                    : null;
        }
      };
      apply("hit", hit);
      apply("kill", kill);
      hitsound = next.hit || next.kill ? next : null;
      return requireDetail();
    },
    async applyHitsoundsWithSettings(path, text, expectedProfileId, hit, kill) {
      await api.writeManagedCfg(path, text, expectedProfileId, "sounds");
      return api.applyHitsounds(hit, kill);
    },
    async removeHitsounds() {
      hitsound = null;
      return requireDetail();
    },

    // --- links (already browser-safe in bridge.ts) ---------------------------
    openExternal,
    openEmbeddedPage,

    // --- your mods and GameBanana -------------------------------------------
    async prepareImportModArchive() {
      throw notInPreview("Importing a mod archive");
    },
    async prepareImportModFolder() {
      throw notInPreview("Importing a mod folder");
    },
    async prepareGameBananaMod(id: number, fileId: number, section: GameBananaSection = "mod") {
      pendingModImport = null;
      const listing = previewGameBananaListing(id, section);
      const variants = await this.gameBananaDownloadVariants(id, section);
      const file = variants.find((variant) => variant.id === fileId);
      if (listing?.route !== "mod" || !file) throw notInPreview(`Installing mod ${id}`);
      await previewGameBananaDownload(section, id, file);
      const token = `preview-mod-${id}-${fileId}-${Date.now()}`;
      pendingModImport = { token, id, fileId, section };
      return {
        token,
        choices: [
          {
            id: "0:0",
            name: listing.name,
            path: `${listing.name}.vpk`,
            files: 1,
            bytes: 4200000,
            contentRoots: section === "sound" ? ["sound"] : ["materials"],
            disabledReason: null,
            soundSlots: [],
          },
        ],
        readmes: [
          {
            path: "Preview instructions.txt",
            text: "Preview data: this simulates a reviewed mod import without writing game files.",
            truncated: false,
          },
        ],
      };
    },
    async confirmModImportAsHud() {
      throw notInPreview("Installing a HUD from a mod review");
    },
    async confirmModImport(token: string, choices: string[]) {
      const pending = pendingModImport;
      if (!pending || pending.token !== token)
        throw new Error("Choose the mod again to review it.");
      pendingModImport = null;
      if (choices.length !== 1 || choices[0] !== "0:0") throw new Error("Choose an available mod.");
      previewDownloaded = null;
      return previewInstallGameBanana(pending.id, pending.fileId, pending.section);
    },
    async prepareGameBananaHitsounds(id: number, fileId: number) {
      const listing = previewGameBananaListing(id, "sound");
      const variants = await this.gameBananaDownloadVariants(id, "sound", "sound");
      if (
        (listing?.route !== "hitSound" && listing?.route !== "killSound") ||
        !variants.some((file) => file.id === fileId)
      ) {
        throw notInPreview(`Preparing sound ${id}`);
      }
      // Preview data cannot play, but the library still shows the handoff.
      return {
        slot: listing.route === "hitSound" ? ("hit" as const) : ("kill" as const),
        title: listing.name,
        sounds: [
          {
            token: `preview-gb-${id}-${fileId}`,
            name: listing.name,
            info: {
              formatTag: 1,
              channels: 1,
              sampleRate: 22050,
              bitsPerSample: 16,
              dataBytes: 7938,
              durationMs: 180,
            },
            converted: false,
          },
        ],
        skipped: 0,
        truncated: false,
      };
    },
    async cancelModImport(token: string) {
      if (pendingModImport?.token === token) pendingModImport = null;
    },
    async removeMod(id: string) {
      mods = mods.filter((mod) => mod.id !== id);
      modsPayload = {
        ...modsPayload,
        status: {
          ...modsPayload.status,
          profileParticleMods: (modsPayload.status.profileParticleMods ?? []).filter((modId) =>
            mods.some((mod) => mod.id === modId),
          ),
        },
        profileParticleSources: particleSources(),
      };
      return requireDetail();
    },
    async setModEnabled(id: string, enabled: boolean) {
      mods = mods.map((mod) => {
        if (mod.id !== id) return mod;
        if (enabled) {
          const { inactivePack, ...rest } = mod;
          return { ...rest, pack: inactivePack ?? mod.pack };
        }
        return mod.inactivePack
          ? mod
          : { ...mod, inactivePack: mod.pack, pack: `execs-inactive-${mod.id}` };
      });
      modsPayload = { ...modsPayload, profileParticleSources: particleSources() };
      return requireDetail();
    },
    async copyModToProfile(id: string, targetProfileId: string) {
      const mod = mods.find((entry) => entry.id === id);
      const target = library?.profiles.find((entry) => entry.id === targetProfileId);
      if (!mod || !target || target.id === library?.activeProfileId)
        throw notInPreview("Copying to this profile");
      const targetMods = [...(savedMods.get(target.id) ?? []), { ...mod, id: `${mod.id}-copy` }];
      savedMods.set(target.id, targetMods);
      return { ...requireDetail(), id: target.id, name: target.name, mods: targetMods };
    },
    async checkModUpdates() {
      return mods
        .filter((mod) => mod.source.kind === "gamebanana")
        .map((mod) => ({
          id: mod.id,
          updatedAt: Date.parse(mod.installedAt) / 1000 + 86_400,
          updateAvailable: true,
          error: null,
        }));
    },
    async searchGameBananaMods(
      query: string,
      sort,
      category: number | null,
      page: number,
      includeMature = false,
      _refresh = false,
      section: GameBananaSection = "mod",
      game: GameId = "tf2",
    ) {
      const needle = query.trim().toLowerCase();
      const exported = await readExportedListing(category, page);
      const records =
        exported ??
        (game === "deadlock"
          ? section === "sound"
            ? PREVIEW_DEADLOCK_SOUND_RECORDS
            : PREVIEW_DEADLOCK_RECORDS
          : section === "sound"
            ? PREVIEW_GAMEBANANA_SOUND_RECORDS
            : PREVIEW_GAMEBANANA_RECORDS);
      const matching = records.filter((record) => {
        const hitsQuery = needle === "" || record.name.toLowerCase().includes(needle);
        return (
          hitsQuery &&
          (category === null ||
            record.categoryId === category ||
            record.subCategoryId === category) &&
          (includeMature || !record.mature)
        );
      });
      const perPage = 20;
      const start = (page - 1) * perPage;
      const slice = previewGameBananaOrder(matching, sort).slice(start, start + perPage);
      return {
        records: slice,
        total:
          category === null
            ? ({ kind: "estimated", value: matching.length } as const)
            : ({ kind: "exact", value: matching.length } as const),
        perPage,
        complete: start + slice.length >= matching.length,
        ordering: "server" as const,
        filters: {
          query: "global" as const,
          category: "global" as const,
          contentRating: "global" as const,
          installability: category === null ? ("page" as const) : ("global" as const),
        },
        cache: { source: "network" as const, freshForMs: 10 * 60_000 },
      };
    },
    async gameBananaModCategories(
      _refresh = false,
      section: GameBananaSection = "mod",
      game: GameId = "tf2",
      parentCategory?: number,
    ) {
      if (parentCategory !== undefined) {
        if (game === "deadlock" && section === "mod" && parentCategory === 31713) {
          return PREVIEW_DEADLOCK_HUD_SUBCATEGORIES;
        }
        return [];
      }
      if (game === "deadlock") {
        return section === "sound"
          ? PREVIEW_DEADLOCK_SOUND_CATEGORIES
          : PREVIEW_DEADLOCK_CATEGORIES;
      }
      return section === "sound"
        ? PREVIEW_GAMEBANANA_SOUND_CATEGORIES
        : PREVIEW_GAMEBANANA_CATEGORIES;
    },
    async gameBananaModPicture() {
      return null;
    },
    async gameBananaPreviewAudio(url: string): Promise<ArrayBuffer> {
      return buildPreviewHitsoundWav({
        source: { kind: "custom", sha256: url.slice(-64).padStart(64, "a"), name: "preview" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      });
    },
    async gameBananaDownloadVariants(
      id: number,
      section: GameBananaSection = "mod",
      fileUse: GameBananaFileUse = "pack",
      _game: GameId = "tf2",
    ): Promise<GameBananaDownloadVariant[]> {
      const listing = previewGameBananaListing(id, section);
      const soundSlot = listing?.route === "hitSound" || listing?.route === "killSound";
      const allowed =
        listing?.route === "mod" ||
        (soundSlot && fileUse === "sound") ||
        (listing?.route === "hud" && fileUse === "hud");
      if (!listing || !allowed) {
        throw notInPreview(`GameBanana files for ${id}`);
      }
      const files: GameBananaDownloadVariant[] = [
        {
          id: id * 10 + 1,
          fileName: `${listing.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.zip`,
          description: "Main version from the author",
          sizeBytes: id === 900_005 ? 640_000_000 : 4_200_000,
          addedAt: listing.addedAt,
          supported: true,
          splitPart: false,
        },
      ];
      if (id === 700_001) {
        // A split upload: two parts that only work together, plus an addon.
        const added = listing.addedAt ?? 1_760_000_000;
        const day = 86_400;
        return [
          {
            id: id * 10 + 1,
            fileName: "vintage_sniper_-_part_1.zip",
            description: "PART 1",
            sizeBytes: 48_000_000,
            addedAt: added,
            supported: false,
            splitPart: true,
          },
          {
            id: id * 10 + 2,
            fileName: "vintage_sniper_-_part_2.zip",
            description: "PART 2",
            sizeBytes: 31_500_000,
            addedAt: added - day,
            supported: false,
            splitPart: true,
          },
          {
            id: id * 10 + 3,
            fileName: "vintage_sniper_scope_overlay.7z",
            description: "Optional scope overlay",
            sizeBytes: 820_000,
            addedAt: added - 400 * day,
            supported: true,
            splitPart: false,
          },
        ];
      }
      if (id === 700_000) {
        files.push({
          id: id * 10 + 2,
          fileName: "alternate-layout.7z",
          description: "Alternate layout from the author",
          sizeBytes: 3_100_000,
          addedAt: listing.addedAt,
          supported: true,
          splitPart: false,
        });
      }
      if (id === 900_001) {
        return [
          {
            id: 9_000_011,
            fileName: "hud--.zip",
            description: "Main HUD",
            sizeBytes: 3_420_000,
            addedAt: listing.addedAt,
            supported: true,
            splitPart: false,
          },
          {
            id: 9_000_012,
            fileName: "hud--optional-font.rar",
            description: "Minimal font addon",
            sizeBytes: 640_000,
            addedAt: listing.addedAt,
            supported: true,
            splitPart: false,
          },
        ];
      }
      if (id === 900_003) {
        return [
          {
            id: 9_000_031,
            fileName: "shadow-haze-blue.rar",
            description: "Blue skin",
            sizeBytes: 18_150_000,
            addedAt: listing.addedAt,
            supported: true,
            splitPart: false,
          },
          {
            id: 9_000_032,
            fileName: "shadow-haze-voicelines.rar",
            description: "VOICELINES",
            sizeBytes: 8_680_000,
            addedAt: listing.addedAt,
            supported: true,
            splitPart: false,
          },
        ];
      }
      return files;
    },

    // --- preloader ----------------------------------------------------------
    async getPreloaderStatus() {
      return { ...modsPayload, profileParticleSources: particleSources() };
    },
    async recoverPreloader() {
      modsPayload = { ...modsPayload, recoveryRequired: false };
      return { ...modsPayload, profileParticleSources: particleSources() };
    },
    async getDefaultMods() {
      return { cached: true, catalog: PREVIEW_MODS_CATALOG };
    },
    async applyPreloaderMods(
      addons: string[],
      particleMods: string[],
      profileParticleMods: string[] = [],
    ) {
      modsPayload = {
        ...modsPayload,
        status: {
          ...modsPayload.status,
          addons,
          particleMods,
          profileParticleMods,
          stale: false,
        },
      };
      return {
        patchedFiles: modsPayload.status.patchedFiles,
        skipped: [],
        addonsInstalled: addons,
        particleModsInstalled: particleMods,
        customVpkWritten: true,
        gameinfoBypassed: modsPayload.status.gameinfoBypassed,
        baselineReset: false,
        synthesizedVmts: 0,
        relocatedModelMaterials: 0,
      };
    },
    async setGameinfoBypass(enabled: boolean) {
      modsPayload = {
        ...modsPayload,
        status: { ...modsPayload.status, gameinfoBypassed: enabled, gameinfoBypassWanted: enabled },
      };
      return modsPayload;
    },
    async setProfilePreload(enabled: boolean) {
      modsPayload = { ...modsPayload, profilePreload: enabled };
      if (viewmodel) {
        viewmodel = { ...viewmodel, preload: enabled };
      }
      return modsPayload;
    },
    async launchTf2(syncSteam?: boolean, reviewToken?: string, adoptSteam = false) {
      if (syncSteam || adoptSteam) {
        if (reviewToken !== `preview:${launchOptions}:${steamLaunchOptions}`)
          throw new Error("Launch options changed. Review again.");
        if (adoptSteam) launchOptions = steamLaunchOptions;
        else steamLaunchOptions = launchOptions;
      }
      // Steam is not reachable from the preview; the button is a no-op here.
    },
    async cancelTf2Launch() {
      lifecycle = { ...lifecycle, launchingTf2: false };
      return true;
    },
    async repairGameFiles() {
      lifecycle = { ...lifecycle, steamVerification: true };
      modsPayload = {
        ...modsPayload,
        repairInProgress: true,
        status: { ...modsPayload.status, untrackedModified: [] },
      };
    },
    async completeGameFileRepair() {
      lifecycle = { ...lifecycle, steamVerification: false };
      modsPayload = { ...modsPayload, repairInProgress: false };
      return true;
    },
    async cancelGameFileRepair() {
      lifecycle = { ...lifecycle, steamVerification: false };
      modsPayload = { ...modsPayload, repairInProgress: false };
      return true;
    },
    async revertPreloader() {
      modsPayload = {
        ...modsPayload,
        status: {
          ...modsPayload.status,
          gameinfoBypassed: false,
          gameinfoBypassWanted: false,
          addons: [],
          particleMods: [],
          profileParticleMods: [],
          patchedFiles: [],
          customVpkPresent: false,
          stale: false,
          untrackedModified: [],
        },
      };
      return {
        restoredFiles: [],
        failures: [],
        gameinfoRestored: true,
        customVpkRemoved: true,
      };
    },

    // --- updater ------------------------------------------------------------
    async getAppVersion() {
      const { PREVIEW_APP_VERSION } = await import("./updater-ui");
      return PREVIEW_APP_VERSION;
    },
    async getInstallHealth() {
      return {
        tf2Root: BROWSED.path,
        libraryUsable: true,
        rootMismatch: false,
        activeLayer: "comfig" as const,
        profiles: [
          {
            id: "main",
            name: "Main",
            active: true,
            trackedFiles: 412,
            missingFiles: 0,
            missingExamples: [],
            uncachedDownloads: [],
            needsLegacyLibrary: false,
          },
          {
            id: "casual",
            name: "Casual",
            active: false,
            trackedFiles: 188,
            missingFiles: 0,
            missingExamples: [],
            uncachedDownloads: ["Flat Textures v1"],
            needsLegacyLibrary: false,
          },
        ],
        recovery: { pendingSwitch: null, profileUpdate: false, casual: false, unknown: false },
        steamAccountFound: true,
        cloudConfigPresent: true,
        hudCatalogAgeSeconds: 3 * 86_400,
        legacyLibraryPresent: false,
        gameRunning: previewLocked(state),
      };
    },
    async getDiagnostics() {
      const { PREVIEW_APP_VERSION } = await import("./updater-ui");
      return `execs ${PREVIEW_APP_VERSION}\nOS: preview\nTF2: ${BROWSED.path}\nProfiles: 1 (active: Main)\npanic.log: none\n`;
    },
    async checkAppUpdate() {
      return previewUpdate(state);
    },
    async sceneState() {
      return previewSceneFor(await loadScene(), mods);
    },
    async sceneCharacter(cls, item, look) {
      return readExportedPack(
        "character",
        `${cls}-${item ?? "own"}`,
        look,
        await sceneModsFor(cls, item),
      );
    },
    async sceneHands(cls, item, look) {
      return readExportedPack(
        "hands",
        `${cls}-${item ?? "own"}`,
        look,
        await sceneModsFor(cls, item),
      );
    },
    async sceneProp(model, look) {
      return readExportedPack("prop", model.replaceAll("/", "_"), look);
    },
    async scenePlace(id) {
      return readExportedPack("place", id, null);
    },
    async deadlockSceneState() {
      await addExportedDeadlockMods();
      const active = deadlockProfiles.find(({ id }) => id === activeDeadlockProfileId);
      return previewDeadlockScene(active?.mods ?? [], ({ source }) => {
        if (source.kind !== "gameBanana") return null;
        const listing = previewGameBananaListing(
          source.id,
          source.section === "sound" ? "sound" : "mod",
        );
        return listing?.subCategoryId ?? listing?.categoryId;
      });
    },
    async deadlockSceneHero(hero, look) {
      const active = deadlockProfiles.find(({ id }) => id === activeDeadlockProfileId);
      const on = (active?.mods ?? []).filter((mod) => mod.enabled);
      return previewDeadlockHero(
        hero,
        look,
        on.map(({ id }) => id),
      );
    },
    async deadlockScenePlace(id) {
      return previewDeadlockPlace(id);
    },
    async deadlockScenePortrait(hero) {
      return previewDeadlockPortrait(hero);
    },
    async sceneHud(look) {
      return readExportedPack("hud", "", look, hudState.installed ? [hudState.installed.id] : []);
    },
    async sceneHudFont() {
      return readExportedFont(hudState.installed?.id ?? "");
    },
    async installAppUpdate(onProgress) {
      lifecycle = { ...lifecycle, installingUpdate: true };
      onProgress("downloading");
      onProgress("installing");
      onProgress("restarting");
    },
  };

  return api;
}

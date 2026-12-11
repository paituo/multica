import { join } from "path";

/**
 * Which identity this process runs under, and therefore which on-disk
 * namespace it owns.
 *
 * Three builds share one source tree:
 *
 *   stable    the shipped app. userData defaults to `appData/Multica`, which
 *             is what an installed 0.14.0 client already owns.
 *   canary    `pnpm dev`. Separate name + userData so a dev window never
 *             fights the installed app for the single-instance lock.
 *   preview   a portable (unpacked) build that must run *alongside* the
 *             installed client instead of replacing it. Same daemon profile
 *             (it derives from the API URL, not from here), but its own name
 *             and userData.
 *
 * Why the preview build cannot reuse `appData/Multica`: `requestSingleInstanceLock()`
 * keys off the userData path, so two processes pointed at one directory means
 * the second silently quits, and two Chromium instances sharing a live LevelDB
 * profile can corrupt it. The lock file is the visible symptom; the profile is
 * the actual reason.
 */
export const STABLE_APP_NAME = "Multica";
export const CANARY_APP_NAME = "Multica Canary";
export const PREVIEW_APP_NAME = "Multica Preview";

export interface AppIdentity {
  /** Value for `app.setName()`. Drives the window title and WM_CLASS. */
  name: string;
  /**
   * Absolute userData path, or `null` to leave Electron's default in place
   * (`appData/<name>`, which is exactly what the stable build wants).
   */
  userDataPath: string | null;
  /** True only for the portable preview build. */
  portable: boolean;
  /** AppUserModelID prefix discriminator — keeps taskbar entries apart. */
  appUserModelId: string;
}

export interface IdentityInput {
  isDev: boolean;
  /** `__MULTICA_PORTABLE__`, i.e. a build made with MULTICA_PORTABLE_BUILD=1. */
  portable: boolean;
  /** `app.getPath("appData")` — must be resolved by the caller. */
  appDataPath: string;
  /** `DESKTOP_APP_SUFFIX`, letting parallel worktrees run dev side by side. */
  devSuffix?: string;
  /**
   * `--instance` name. `null` means the default instance, which owns the
   * historical `appData/Multica` directory so an in-place upgrade keeps its
   * window state and login.
   */
  instance?: string | null;
}

const STABLE_AUMID = "ai.multica.desktop";
const DEV_AUMID = "ai.multica.desktop.dev";
const PREVIEW_AUMID = "ai.multica.desktop.preview";

/**
 * userData directory for an instance. Single definition on purpose: the
 * registry, the migration step, and this function must agree, or an instance
 * would be created in one place and looked up in another.
 */
export function instanceDirName(instance: string | null): string {
  return instance ? `${STABLE_APP_NAME}-${instance}` : STABLE_APP_NAME;
}

export function resolveAppIdentity(input: IdentityInput): AppIdentity {
  const { isDev, portable, appDataPath, devSuffix, instance } = input;

  // Dev wins over portable: a dev run is never packaged, so there is nothing
  // to coexist with — and `pnpm dev` must keep landing in "Multica Canary".
  if (isDev) {
    const base = devSuffix ? `${CANARY_APP_NAME} ${devSuffix}` : CANARY_APP_NAME;
    const name = instance ? `${base} (${instance})` : base;
    return {
      name,
      userDataPath: join(appDataPath, name),
      portable: false,
      appUserModelId: DEV_AUMID,
    };
  }

  if (portable) {
    return {
      name: PREVIEW_APP_NAME,
      userDataPath: join(appDataPath, PREVIEW_APP_NAME),
      portable: true,
      appUserModelId: PREVIEW_AUMID,
    };
  }

  // Named instance: its own directory, window title, and taskbar identity, so
  // two shortcuts pointing at two servers never merge into one window group
  // and never fight over the single-instance lock (which keys off userData).
  if (instance) {
    return {
      name: `${STABLE_APP_NAME} (${instance})`,
      userDataPath: join(appDataPath, instanceDirName(instance)),
      portable: false,
      appUserModelId: `${STABLE_AUMID}.${instance}`,
    };
  }

  return {
    name: STABLE_APP_NAME,
    userDataPath: null,
    portable: false,
    appUserModelId: STABLE_AUMID,
  };
}

// --- Portable flag, readable from modules that must not import index.ts -----
// `__MULTICA_PORTABLE__` is a build-time constant; daemon-manager and updater
// would otherwise have to import the entry module (a cycle) or read the global
// themselves (undefined under vitest). index.ts publishes it here once, before
// any consumer runs.

let portableBuild = false;

export function markPortableBuild(): void {
  portableBuild = true;
}

/**
 * Preview builds attach to whatever daemon already owns the profile instead of
 * restarting it, and never self-update — both would reach outside their own
 * sandbox and disturb the installed client.
 */
export function isPortableBuild(): boolean {
  return portableBuild;
}

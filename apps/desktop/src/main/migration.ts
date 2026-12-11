import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  isOfficialServer,
  parseRuntimeConfig,
  runtimeConfigFromApiUrl,
  serverSlug,
} from "../shared/runtime-config";
import { instanceDirName } from "./portable-identity";
import { WINDOW_STATE_FILENAME } from "./window-state";

/**
 * One-time relocation of a self-hosted configuration into its own instance.
 *
 * Background: until now the desktop client had exactly one server address,
 * read from `~/.multica/desktop.json`. A self-hosted user therefore kept
 * pulling the shared `appData/Multica` directory around with them. Now that
 * the default instance is pinned to the hosted service, that directory's login
 * and window state belong to a server the default instance no longer talks to
 * — leaving them in place would show an empty hosted account while the real
 * session sat unused next door.
 *
 * Synchronous by necessity: this must complete *before* `app.setPath("userData")`
 * and before Electron opens a Chromium profile, so there is no event loop to
 * await on. Every operation here is small (a few files, no recursion over the
 * cache) so blocking startup for a few milliseconds is acceptable.
 *
 * Conservative by design:
 *   • Only the default instance migrates, and only when the legacy address is
 *     not the hosted service.
 *   • Copies a minimal, known set of files — never the whole Chromium cache.
 *   • Renames the old directory instead of deleting it, so a bad migration is
 *     recoverable by hand.
 *   • Every failure degrades to "not migrated" rather than blocking launch.
 */

/** Files worth carrying over. Cache/GPU/Code Cache are deliberately excluded. */
export const MIGRATION_ENTRIES = [
  "Local Storage",
  "Session Storage",
  WINDOW_STATE_FILENAME,
] as const;

export type MigrationReason =
  | "no-legacy-config"
  | "invalid-legacy-config"
  | "already-official"
  | "target-exists"
  | "ready";

export interface MigrationPlan {
  needed: boolean;
  reason: MigrationReason;
  /** `~/.multica/desktop.json` — the single shared config, pre-migration. */
  legacyConfigPath: string;
  /** `appData/Multica`. */
  legacyUserDataPath: string;
  legacyApiUrl: string | null;
  /** Instance name derived from the legacy address, e.g. `10-1-6-137-3100`. */
  targetInstance: string | null;
  /** `appData/Multica-<slug>`. */
  targetUserDataPath: string | null;
  /** `appData/Multica.legacy-<slug>` — the renamed original. */
  backupUserDataPath: string | null;
  /** Where the consumed legacy config is parked. */
  backupConfigPath: string | null;
}

export interface MigrationResult {
  applied: boolean;
  /** Set when the copy succeeded but renaming the original failed. */
  warnings: string[];
  plan: MigrationPlan;
}

export function planMigration(options: {
  configPath: string;
  appDataPath: string;
}): MigrationPlan {
  const { configPath, appDataPath } = options;
  const legacyUserDataPath = join(appDataPath, instanceDirName(null));
  const empty: MigrationPlan = {
    needed: false,
    reason: "no-legacy-config",
    legacyConfigPath: configPath,
    legacyUserDataPath,
    legacyApiUrl: null,
    targetInstance: null,
    targetUserDataPath: null,
    backupUserDataPath: null,
    backupConfigPath: null,
  };

  let raw: string;
  try {
    raw = readFileSync(configPath, "utf-8");
  } catch {
    return empty;
  }

  let apiUrl: string;
  try {
    apiUrl = parseRuntimeConfig(raw).apiUrl;
  } catch {
    // A hand-edited or half-written config is not evidence of a self-hosted
    // setup; leave it alone and let the normal error path surface it.
    return { ...empty, reason: "invalid-legacy-config" };
  }

  if (isOfficialServer(apiUrl)) {
    return { ...empty, reason: "already-official", legacyApiUrl: apiUrl };
  }

  const targetInstance = serverSlug(apiUrl);
  const targetUserDataPath = join(appDataPath, instanceDirName(targetInstance));

  // A populated target means a previous run already migrated (or the user
  // created this instance by hand). Either way, do not touch it.
  if (hasStoredSession(targetUserDataPath)) {
    return {
      ...empty,
      reason: "target-exists",
      legacyApiUrl: apiUrl,
      targetInstance,
      targetUserDataPath,
    };
  }

  return {
    needed: true,
    reason: "ready",
    legacyConfigPath: configPath,
    legacyUserDataPath,
    legacyApiUrl: apiUrl,
    targetInstance,
    targetUserDataPath,
    backupUserDataPath: join(
      appDataPath,
      `${instanceDirName(null)}.legacy-${targetInstance}`,
    ),
    backupConfigPath: `${configPath}.migrated-${targetInstance}`,
  };
}

/**
 * Move the legacy configuration. Must run before `app.setPath("userData", …)`,
 * so Electron has not yet opened a LevelDB in either directory.
 */
export function applyMigration(
  plan: MigrationPlan,
  options: { migrateSession: boolean },
): MigrationResult {
  if (!plan.needed || !plan.targetUserDataPath || !plan.targetInstance) {
    return { applied: false, warnings: [], plan };
  }
  const warnings: string[] = [];
  const target = plan.targetUserDataPath;

  try {
    mkdirSync(target, { recursive: true });

    if (options.migrateSession) {
      for (const entry of MIGRATION_ENTRIES) {
        const from = join(plan.legacyUserDataPath, entry);
        if (!existsSync(from)) continue;
        // `cpSync` merges into an existing directory, which matters because a
        // previous aborted run may have left a partial target behind.
        cpSync(from, join(target, entry), { recursive: true, force: true });
      }
    }

    // The instance remembers its own address from now on: `--instance=<slug>`
    // alone reaches it, and a server move is a one-line edit here rather than
    // a new shortcut.
    const config = runtimeConfigFromApiUrl(plan.legacyApiUrl ?? "");
    writeFileSync(
      join(target, "desktop.json"),
      `${JSON.stringify(config, null, 2)}\n`,
      "utf-8",
    );
  } catch (err) {
    // Roll the partial copy back so the next launch retries cleanly.
    rmSync(target, { recursive: true, force: true });
    return {
      applied: false,
      warnings: [`migration failed: ${errorMessage(err)}`],
      plan,
    };
  }

  // Park the originals. Renaming can fail while another process holds a
  // handle (a running instance); the copy above is still valid, and the next
  // launch retries the rename.
  if (plan.backupUserDataPath && existsSync(plan.legacyUserDataPath)) {
    try {
      renameSync(plan.legacyUserDataPath, uniquePath(plan.backupUserDataPath));
    } catch (err) {
      warnings.push(
        `could not rename ${plan.legacyUserDataPath}: ${errorMessage(err)}`,
      );
    }
  }

  if (plan.backupConfigPath && existsSync(plan.legacyConfigPath)) {
    try {
      renameSync(plan.legacyConfigPath, uniquePath(plan.backupConfigPath));
    } catch (err) {
      warnings.push(
        `could not rename ${plan.legacyConfigPath}: ${errorMessage(err)}`,
      );
    }
  }

  return { applied: true, warnings, plan };
}

/** True when `dir` holds a Chromium Local Storage profile. */
export function hasStoredSession(dir: string): boolean {
  return existsSync(join(dir, "Local Storage"));
}

/** `x.legacy-a` taken → `x.legacy-a-2`, so repeated runs never overwrite. */
function uniquePath(base: string): string {
  if (!existsSync(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Kept for callers that only need "does this directory exist as a directory".
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

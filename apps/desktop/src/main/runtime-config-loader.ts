import { app } from "electron";
import { readFile } from "fs/promises";
import { join } from "path";
import {
  DEFAULT_RUNTIME_CONFIG,
  parseRuntimeConfig,
  runtimeConfigFromApiUrl,
  runtimeConfigFromDevEnv,
  type RuntimeConfig,
  type RuntimeConfigEnv,
  type RuntimeConfigResult,
} from "../shared/runtime-config";

export async function loadRuntimeConfig(options: {
  isDev: boolean;
  env: RuntimeConfigEnv;
  configPath?: string;
  /**
   * Value of `--server-url`. Highest priority: an explicit address on the
   * command line must win over both the dev env and any remembered config,
   * otherwise a shortcut pointing at a new server would keep opening the old
   * one until the file was hand-edited.
   */
  cliServerUrl?: string | null;
}): Promise<RuntimeConfigResult> {
  if (options.cliServerUrl) {
    try {
      return { ok: true, config: runtimeConfigFromApiUrl(options.cliServerUrl) };
    } catch (err) {
      return { ok: false, error: { message: errorMessage(err) } };
    }
  }

  if (options.isDev) {
    try {
      return { ok: true, config: runtimeConfigFromDevEnv(options.env) };
    } catch (err) {
      return { ok: false, error: { message: errorMessage(err) } };
    }
  }

  const configPath = options.configPath ?? desktopConfigPath();
  try {
    const raw = await readFile(configPath, "utf-8");
    return { ok: true, config: parseRuntimeConfig(raw) };
  } catch (err) {
    if (isMissingFileError(err)) {
      return { ok: true, config: { ...DEFAULT_RUNTIME_CONFIG } };
    }
    return {
      ok: false,
      error: {
        message: `Invalid ${configPath}: ${errorMessage(err)}`,
      },
    };
  }
}

export function desktopConfigPath(): string {
  return join(app.getPath("home"), ".multica", "desktop.json");
}

/**
 * Where an instance remembers its server. The default instance keeps the
 * historical location so an in-place upgrade finds its own config; named
 * instances store it inside their own userData, which keeps them from
 * overwriting each other and makes the directory self-contained.
 */
export function instanceConfigPath(
  instance: string | null,
  userDataPath: string,
): string {
  return instance ? join(userDataPath, "desktop.json") : desktopConfigPath();
}

function isMissingFileError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === "ENOENT",
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type { RuntimeConfig, RuntimeConfigResult };

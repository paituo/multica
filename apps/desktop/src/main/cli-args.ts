/**
 * Launch-time switches that let one executable host several instances, each
 * pointed at a different server with its own userData namespace.
 *
 * Parsing is deliberately strict and tiny: only `--key=value` forms are
 * recognized, and everything else is ignored. Chromium injects a long tail of
 * its own switches (`--allow-file-access-from-files`, `--user-data-dir`, …)
 * into `process.argv`, so a parser that complained about unknown input would
 * be unusable in practice.
 *
 * Why a `--instance` name exists at all: the userData directory has to be
 * known before the runtime config can be read (the config lives inside it), so
 * something must break that cycle. A short name is nicer in a shortcut than a
 * full URL, and it survives an address change — the URL lives in that
 * directory's `desktop.json`, and `--instance=work` keeps working after the
 * server moves to a new IP.
 */

export interface CliArgs {
  /**
   * Instance name, used as the userData suffix (`Multica-<instance>`) and the
   * stable key of the instance registry. `null` means "the default instance".
   */
  instance: string | null;
  /** Server address to use (and remember) for this instance. */
  serverUrl: string | null;
  /**
   * Whether to carry an existing login session over when migrating a legacy
   * configuration into a slugged instance. Opt out with `--no-migrate-session`.
   */
  migrateSession: boolean;
  /** Describe what a migration would do without touching the filesystem. */
  dryRunMigrate: boolean;
  /** Print usage and exit. */
  help: boolean;
}

export interface ParsedCliArgs {
  args: CliArgs;
  /**
   * Human-readable problems found while parsing. The caller decides whether to
   * refuse to start or to continue with defaults — a bad `--instance` must not
   * be silently dropped, because that would land the process in the shared
   * default profile and let it fight an installed client for the single
   * instance lock.
   */
  errors: string[];
}

/**
 * Instances become directory names, so the accepted alphabet is narrow: no
 * separators, no leading dot (`..` would escape `appData`), no traversal.
 * Reserved Windows device names are rejected too — `CON`, `NUL`, and friends
 * create unusable directories.
 */
const INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED_WINDOWS_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const args: CliArgs = {
    instance: null,
    serverUrl: null,
    migrateSession: true,
    dryRunMigrate: false,
    help: false,
  };
  const errors: string[] = [];

  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;

    if (raw === "--help") {
      args.help = true;
      continue;
    }
    if (raw === "--no-migrate-session") {
      args.migrateSession = false;
      continue;
    }
    if (raw === "--dry-run-migrate") {
      args.dryRunMigrate = true;
      continue;
    }

    const eq = raw.indexOf("=");
    if (eq < 0) continue; // Chromium switches without values: ignore.
    const key = raw.slice(2, eq);
    const value = raw.slice(eq + 1);

    if (key === "instance") {
      const problem = validateInstanceName(value);
      if (problem) errors.push(problem);
      else args.instance = value;
      continue;
    }
    if (key === "server-url") {
      const trimmed = value.trim();
      if (!trimmed) errors.push("--server-url requires a non-empty address");
      else args.serverUrl = trimmed;
      continue;
    }
  }

  return { args, errors };
}

export function validateInstanceName(value: string): string | null {
  if (!value) return "--instance requires a name";
  if (!INSTANCE_PATTERN.test(value)) {
    // The pattern already excludes the dangerous shapes; saying which one in
    // the error keeps users from guessing at a silently mangled name.
    return `--instance "${value}" must start with a letter or digit and contain only letters, digits, dot, dash, or underscore`;
  }
  if (RESERVED_WINDOWS_NAMES.has(value.toLowerCase())) {
    return `--instance "${value}" is a reserved device name on Windows`;
  }
  return null;
}

export const CLI_USAGE = `Multica desktop

Usage: Multica.exe [options]

Options:
  --instance=<name>      Run a separate instance with its own window state and
                         login. Creates/uses %APPDATA%\\Multica-<name>.
  --server-url=<url>     Server address for this instance. Remembered in the
                         instance's desktop.json, so later launches may omit it.
  --no-migrate-session   Do not carry the existing login session over when
                         moving a legacy self-hosted configuration.
  --dry-run-migrate      Report what the migration would do, then continue
                         without touching the filesystem.
  --help                 Show this message.

Without --instance the client runs the default instance against the hosted
service (https://api.multica.ai).`;

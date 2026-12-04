import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { ExplorerSearchMatch } from "../shared/explorer-api";

/**
 * The ripgrep half of full-text search.
 *
 * Search used to be a Node-side walk: one `readFile` per candidate, a regex per
 * line. It worked, but a 10 000-file checkout spent seconds in the main process
 * and the reader had no progress and no way to stop. `rg --json` solves all
 * three — it is a compiled multi-threaded searcher that streams machine-readable
 * events, so the main process parses instead of scanning, results arrive as they
 * are found, and stopping is one `kill()`.
 *
 * Everything decision-shaped lives in this file as pure functions
 * (`buildRipgrepArgs`, `RipgrepJsonParser`) so the semantics can be tested
 * without the binary installed; the spawning lives in `explorer-ipc.ts`.
 *
 * The binary comes from `@vscode/ripgrep`, which is a real dependency now:
 * `resolveRipgrepBinary` looks in three places (explicit override, the bundled
 * package, then `rg` on `PATH`) and returns null when none has it, in which case
 * the Node walker runs — with the same options and the same ceilings, so a
 * missing `rg` changes the speed, not the answer.
 * `ExplorerSearchResult.engine` reports which one ran, so this is never a guess
 * from the outside.
 */

/** Where `resolveRipgrepBinary` looks before falling back to `rg` on `PATH`. */
export const RIPGREP_ENV_PATH = "MULTICA_RG_PATH";

export type RipgrepSearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  /** Comma-separated globs, as typed in VS Code's "files to include". */
  include?: string;
  /** Comma-separated globs, as typed in "files to exclude". */
  exclude?: string;
  /**
   * Restrict the search to exactly these repository-relative paths — the
   * sidebar's "仅选中项" switch. Passed as positional arguments, which is how
   * `rg` expresses "search only here".
   */
  files?: string[];
  /** Ceiling for a single file, in bytes. Mirrors the walker's `MAX_SEARCH_FILE_BYTES`. */
  maxFileBytes: number;
};

/** Comma-separated list → trimmed, non-empty entries. */
export function parseGlobList(list: string | undefined): string[] {
  if (!list) return [];
  return list
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * The argument vector for one search.
 *
 * Choices that are not obvious, and why:
 *
 * - `--regexp` rather than a bare positional pattern. `rg foo` puts the pattern
 *   first, so a query of `-something` would be read as a flag; `--regexp` can
 *   never be confused with one. Everything after `--` is a path.
 * - `--case-sensitive` / `--ignore-case` explicitly. rg's default is
 *   smart-case (insensitive only when the pattern has no uppercase), which is
 *   *not* what VS Code's `Aa` switch means — leaving it at the default would
 *   make the toggle lie for a lowercase query.
 * - `--fixed-strings` unless the regex switch is on: VS Code searches literally
 *   by default, `rg` does not.
 * - `--hidden` to reach dotfiles, minus `--glob !.git`: VS Code skips
 *   `.gitignore`d files but does show `.env`, `.github/…`. Without `--hidden`
 *   rg would silently miss them — a difference that shows up as "the file is
 *   right there and the search cannot find it".
 * - No `--sort`. Sorting is the panel's job (a reader can ask for match-count
 *   order), and a sorted rg run has to buffer everything before emitting.
 */
export function buildRipgrepArgs(query: string, options: RipgrepSearchOptions): string[] {
  const args = ["--json", "--no-messages", "--hidden", "--glob", "!.git"];

  args.push(options.matchCase === true ? "--case-sensitive" : "--ignore-case");
  if (options.wholeWord === true) args.push("--word-regexp");
  if (options.regex !== true) args.push("--fixed-strings");

  args.push("--max-filesize", String(Math.max(1, Math.trunc(options.maxFileBytes))));

  for (const pattern of parseGlobList(options.include)) args.push("--glob", pattern);
  for (const pattern of parseGlobList(options.exclude)) args.push("--glob", `!${pattern}`);

  args.push("--regexp", query);

  /**
   * A path is always passed, even to mean "here".
   *
   * `rg PATTERN` with no path does **not** walk the working directory when
   * stdin is not a TTY — it searches stdin instead and blocks until the pipe
   * closes. `spawn` gives a pipe by default, so the first version of this hung
   * on every search with no globs and no scope, silently, with no output at
   * all. `.` says "the working directory" unambiguously, and `--` before the
   * paths keeps a file whose name starts with a dash from being read as a flag.
   */
  const files = (options.files ?? []).filter((path) => path.length > 0);
  args.push("--", ...(files.length > 0 ? files : ["."]));

  return args;
}

/** One file's hits, in the shape the renderer already renders. */
export type RipgrepFileHit = {
  path: string;
  matches: ExplorerSearchMatch[];
  totalMatches: number;
};

export type RipgrepLimits = {
  maxFiles: number;
  maxMatches: number;
  maxMatchesPerFile: number;
};

/** Longest preview kept per match, matching the walker's 400-character cut. */
const PREVIEW_LIMIT = 400;

/**
 * `rg --json` emits newline-delimited objects, one per event:
 *
 * - `begin` / `end` bracket a file, but **only files that produced output** —
 *   verified against ripgrep 15.1.0, where a file with no hit emits nothing at
 *   all. So the live "files searched" count is not derivable from them; the
 *   `summary` event's `stats.searches` is the count, and it only arrives at the
 *   end. Live progress therefore reports matched files and matches, and the
 *   final result carries the true `scanned`.
 * - `match` carries `line_number`, the whole line in `lines.text`, and
 *   `submatches[]` whose `start`/`end` are **byte** offsets into that line.
 * - `summary` closes the stream with totals.
 *
 * Byte offsets are converted to the UTF-16 columns the renderer's `<mark>`
 * slicing needs; a multi-byte character before the hit would otherwise shift
 * the highlight.
 *
 * The parser is deliberately oblivious to process management: `push()` takes
 * text as it arrives (chunks may split a line), `finish()` closes whatever file
 * was open when the process was killed.
 */
export class RipgrepJsonParser {
  private buffer = "";
  private current: { path: string; matches: ExplorerSearchMatch[]; total: number } | null = null;
  private readonly completed: RipgrepFileHit[] = [];
  private matchCount = 0;
  private scannedCount = 0;
  private limit: "files" | "matches" | null = null;

  constructor(private readonly limits: RipgrepLimits) {}

  /** True once a ceiling was reached; the caller should stop the process. */
  get stopped(): boolean {
    return this.limit !== null;
  }

  /** Live counters for the progress channel. */
  get progress(): { matches: number; files: number; scanned: number } {
    return {
      matches: this.matchCount,
      files: this.completed.length + (this.current ? 1 : 0),
      scanned: this.scannedCount,
    };
  }

  /**
   * Feed a stdout chunk; returns the files this chunk completed.
   *
   * Returning them rather than exposing a growing array is what makes streaming
   * cheap: the caller forwards each batch once and never re-scans the whole
   * result set to find what is new.
   */
  push(chunk: string): RipgrepFileHit[] {
    this.buffer += chunk;
    const out: RipgrepFileHit[] = [];
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim().length > 0) this.consume(line, out);
    }
    return out;
  }

  /**
   * Close the stream — the process ended or was killed.
   *
   * Returns only what is still open: every file closed by an `end` event was
   * already handed back by the `push` that read it, and returning them again
   * would make the caller append each hit twice. A truncated trailing line is
   * dropped on purpose — half a JSON object is not evidence of anything.
   */
  finish(): RipgrepFileHit[] {
    const out: RipgrepFileHit[] = [];
    this.buffer = "";
    this.closeCurrent(out);
    return out;
  }

  private consume(line: string, out: RipgrepFileHit[]): void {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      // rg can emit a warning as plain text; it is not a result.
      return;
    }
    if (typeof event !== "object" || event === null) return;
    const record = event as { type?: unknown; data?: unknown };
    const data = (record.data ?? {}) as Record<string, unknown>;

    switch (record.type) {
      case "begin": {
        // `begin` for a file whose `match` events were somehow lost still ends
        // up closed by `end`, so starting here keeps the two balanced.
        const path = readPath(data);
        if (path) this.current = { path, matches: [], total: 0 };
        break;
      }
      case "match": {
        this.consumeMatch(data, out);
        break;
      }
      case "end": {
        const path = readPath(data);
        if (path && this.current === null) this.current = { path, matches: [], total: 0 };
        this.closeCurrent(out);
        break;
      }
      case "summary": {
        const stats = (data.stats ?? {}) as Record<string, unknown>;
        if (typeof stats.searches === "number" && stats.searches >= this.scannedCount) {
          this.scannedCount = stats.searches;
        }
        break;
      }
      default:
        // `context` (only with -C) and `summary` variants: nothing to render.
        break;
    }
  }

  private consumeMatch(data: Record<string, unknown>, out: RipgrepFileHit[]): void {
    const path = readPath(data);
    if (!path) return;
    if (this.current === null || this.current.path !== path) {
      this.closeCurrent(out);
      this.current = { path, matches: [], total: 0 };
    }

    const raw = typeof data.lines === "object" && data.lines !== null
      ? (data.lines as { text?: unknown }).text
      : undefined;
    const text = typeof raw === "string" ? raw.replace(/\r?\n$/, "") : "";
    const lineNumber = data.line_number;
    const submatches = Array.isArray(data.submatches) ? data.submatches : [];
    const buffer = Buffer.from(text, "utf8");

    for (const candidate of submatches) {
      if (typeof candidate !== "object" || candidate === null) continue;
      const sub = candidate as { start?: unknown; end?: unknown };
      const start = typeof sub.start === "number" ? sub.start : 0;
      const end = typeof sub.end === "number" ? sub.end : start;
      const column = buffer.subarray(0, start).toString("utf8").length + 1;
      const length = Math.max(0, buffer.subarray(start, end).toString("utf8").length);

      this.matchCount += 1;
      this.current.total += 1;
      if (this.current.matches.length < this.limits.maxMatchesPerFile) {
        this.current.matches.push({
          line: typeof lineNumber === "number" ? lineNumber : 1,
          column,
          length,
          preview: text.slice(0, PREVIEW_LIMIT),
          // The matched span, decoded the same way as `column`/`length`, so a
          // replace can verify it is still looking at the same text.
          text: buffer.subarray(start, end).toString("utf8"),
        });
      }
      if (this.matchCount >= this.limits.maxMatches) {
        this.limit = "matches";
        return;
      }
    }
  }

  private closeCurrent(out: RipgrepFileHit[]): void {
    const file = this.current;
    this.current = null;
    if (!file) return;
    if (file.total === 0) return;
    if (this.completed.length >= this.limits.maxFiles) {
      this.limit = this.limit ?? "files";
      return;
    }
    const hit: RipgrepFileHit = {
      path: file.path,
      matches: file.matches,
      totalMatches: file.total,
    };
    this.completed.push(hit);
    out.push(hit);
    if (this.completed.length >= this.limits.maxFiles) this.limit = this.limit ?? "files";
  }
}

/**
 * A path out of an rg event, normalised to the POSIX form the rest of the
 * explorer uses. Windows rg prints `src\main\app.ts`; every other channel in
 * this window speaks `src/main/app.ts`, and a tree reveal or a tab id built
 * from the wrong separator would simply not match.
 */
function readPath(data: Record<string, unknown>): string | null {
  const path = data.path;
  if (typeof path !== "object" || path === null) return null;
  const text = (path as { text?: unknown }).text;
  if (typeof text !== "string" || text.length === 0) return null;
  return text.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Locate a usable `rg`.
 *
 * Order matters: an explicit override wins, a bundled binary is next (so a
 * packaged app never depends on the machine), and a developer's `PATH` copy is
 * the last resort. Null means "no ripgrep" and the caller falls back — that is
 * a supported state, not an error.
 */
let cachedBinary: string | null | undefined;

export async function resolveRipgrepBinary(): Promise<string | null> {
  if (cachedBinary !== undefined) return cachedBinary;

  const override = process.env[RIPGREP_ENV_PATH];
  if (override && (await canRun(override))) {
    cachedBinary = override;
    return cachedBinary;
  }

  const bundled = bundledRipgrepPath();
  if (bundled && (await canRun(bundled))) {
    cachedBinary = bundled;
    return cachedBinary;
  }

  if (await canRun("rg")) {
    cachedBinary = "rg";
    return cachedBinary;
  }

  cachedBinary = null;
  return cachedBinary;
}

/** Test seam: forget a probed result (used by the unit tests). */
export function resetRipgrepBinaryCache(): void {
  cachedBinary = undefined;
}

/**
 * `@vscode/ripgrep`'s binary, wherever this build keeps it.
 *
 * Since 1.18 that package is a pure-JS wrapper: `rgPath` is `require.resolve`
 * of a *per-platform* optional dependency (`@vscode/ripgrep-win32-x64`, …), so
 * the answer already points at a real file on disk rather than a path built by
 * hand. When the platform package for `process.arch` was never installed the
 * wrapper throws instead of returning undefined, which lands in the same catch
 * — an x64 build made on an arm64 host is exactly that case, and the fallback
 * walker is the honest outcome there.
 *
 * Resolved through `require` rather than a static import so a checkout that has
 * not run `pnpm install` yet falls through to `rg` on `PATH` instead of failing
 * at import time. The module is ESM, which `require` reaches because the
 * runtime is Node 22+ (Electron 44); if that ever stops being true the catch
 * turns it into "no ripgrep", not a crash.
 */
function bundledRipgrepPath(): string | null {
  let resolved: string | null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require("@vscode/ripgrep") as { rgPath?: unknown };
    resolved = typeof loaded.rgPath === "string" ? loaded.rgPath : null;
  } catch {
    return null;
  }
  if (resolved === null) return null;

  // In a packaged app the path points inside `app.asar`. Electron's asar layer
  // answers `existsSync` for it — the file looks present — but that is all it
  // does: `child_process.spawn()` on the in-archive path fails with ENOENT.
  // Measured twice on the same packaged asar, once on Electron 44.9.3 (the
  // version we ship) and once on 40.2.1, with identical results; the
  // `app.asar.unpacked` twin ran and printed `ripgrep 15.0.0` in both. So the
  // rewrite below is a correctness fix, not a preference: without it a
  // packaged build reports ripgrep as installed and then fails to start it.
  // It is one half of a pair — `asarUnpack` in electron-builder.yml puts the
  // real file on disk. With no unpacked twin the package's own path is
  // returned and the `--version` probe decides, exactly as before.
  const unpacked = unpackedBinaryPath(resolved);
  if (unpacked !== resolved && existsSync(unpacked)) return unpacked;
  return resolved;
}

/**
 * Rewrite a path inside `app.asar` to its `app.asar.unpacked` twin.
 *
 * A pure string transform so it can be tested without an archive on hand. The
 * separator is captured rather than assumed: `@vscode/ripgrep` builds `rgPath`
 * with `path.join`, so a Windows build gives backslashes while macOS and Linux
 * builds give slashes, and rewriting only one of them would leave ripgrep
 * broken on exactly one platform.
 */
export function unpackedBinaryPath(candidate: string): string {
  return candidate.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
}

function canRun(binary: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    execFile(binary, ["--version"], { windowsHide: true, timeout: 5_000 }, (error) => {
      resolvePromise(error === null);
    });
  });
}

import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import type {
  ExplorerExternalFile,
  ExplorerExternalOrigin,
  ExplorerFileContent,
  ExplorerResult,
} from "../shared/explorer-api";
import { failure } from "./explorer-paths";

/**
 * The read-only channel to the world outside the task directory.
 *
 * Symbol jumps land outside the checkout by design: a Go definition for
 * `fmt.Println` lives in `$GOROOT/src/fmt/print.go`, and one for a third-party
 * type lives somewhere under `$GOMODCACHE`. Those are absolute paths the
 * renderer cannot construct and, by the rules of `resolveInside`, cannot ask
 * for. This module adds the one exception, and it is deliberately not a
 * relaxation of `resolveInside`:
 *
 * - exactly three roots are whitelisted — the window's own roots, `$GOROOT`,
 *   `$GOMODCACHE` (the third root, `worktree`, is what "the repo" means here);
 * - containment is checked lexically *and* after `realpath`, so a symlink
 *   inside the module cache cannot point the jump at `~/.ssh`;
 * - only source-shaped extensions are served, because those roots are full of
 *   executables (`$GOROOT/bin/go.exe`, `$GOROOT/pkg/tool/**`) that no reader
 *   means to open;
 * - nothing here writes. There is no counterpart channel.
 */

/** Ceiling for an external read, matching the ordinary text path. */
const MAX_EXTERNAL_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8_192;
const GO_ENV_TIMEOUT_MS = 5_000;

/**
 * Extensions this channel serves.
 *
 * A closed list rather than "not a binary", because the roots hold hundreds of
 * megabytes of toolchain artefacts and the cost of a wrong `null` here is one
 * un-previewable file, while the cost of a wrong `true` is reading a PE image
 * into the renderer. `.go`/`.s`/`.h`/`.c` are what gopls actually jumps to;
 * the rest are the manifest and doc files a module or the standard library
 * occasionally points at.
 */
const ALLOWED_EXTENSIONS = new Set([
  ".go",
  ".s",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".f",
  ".f90",
  ".m",
  ".mod",
  ".sum",
  ".work",
  ".tmpl",
  ".proto",
  ".json",
  ".yaml",
  ".yml",
  ".md",
  ".txt",
  ".css",
  ".js",
  ".ts",
  ".tsx",
  ".html",
  ".sh",
  ".bat",
  ".ps1",
  ".py",
]);

/** The two Go roots, as `go env` reports them. Either may be missing. */
export type GoRoots = { goroot: string | null; modcache: string | null };

export type ExternalHome = { origin: ExplorerExternalOrigin; root: string };

function insideLexically(root: string, target: string): boolean {
  const normalise = (path: string) =>
    process.platform === "win32" ? path.toLowerCase() : path;
  const base = normalise(root);
  const value = normalise(target);
  return value === base || value.startsWith(base.endsWith(sep) ? base : base + sep);
}

/**
 * Is `candidate` inside `root`, both as written and after resolving symlinks?
 *
 * The second check is the one that matters: `$GOMODCACHE` is frequently a
 * junction to another drive on Windows, and a module can ship a symlink out of
 * its own directory. A path that does not exist cannot be realpath'd and is
 * therefore not accepted — unlike the diff path, where a missing file is legal,
 * there is nothing to read here.
 */
async function within(candidate: string, root: string): Promise<string | null> {
  const absoluteRoot = resolve(root);
  if (!insideLexically(absoluteRoot, candidate)) return null;
  try {
    const [realRoot, realCandidate] = await Promise.all([realpath(absoluteRoot), realpath(candidate)]);
    if (!insideLexically(realRoot, realCandidate)) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

/**
 * Which whitelisted root an absolute path belongs to.
 *
 * Order is the priority: the checkout wins over the Go roots, so a repository
 * that happens to sit inside `$GOPATH` is still reported as the task's own file
 * and does not get a `[标准库]` badge it does not deserve.
 */
export async function classifyExternal(
  candidate: unknown,
  repoRoots: Array<string | null>,
  goRoots: GoRoots,
): Promise<ExternalHome | ReturnType<typeof failure>> {
  if (typeof candidate !== "string") return failure("outside-root");
  if (candidate.length === 0 || candidate.includes("\0")) return failure("outside-root");
  if (!isAbsolute(candidate)) return failure("outside-root");

  const roots: Array<{ path: string; origin: ExplorerExternalOrigin }> = [
    ...repoRoots
      .filter((root): root is string => typeof root === "string" && root.length > 0)
      .map((path) => ({ path, origin: "worktree" as const })),
    ...(goRoots.goroot ? [{ path: goRoots.goroot, origin: "stdlib" as const }] : []),
    ...(goRoots.modcache ? [{ path: goRoots.modcache, origin: "module" as const }] : []),
  ];

  const absolute = resolve(candidate);
  for (const root of roots) {
    const real = await within(absolute, root.path);
    if (real) return { origin: root.origin, root: real };
  }
  return failure("outside-root");
}

/** Whether the extension is on the allowlist above. Lower-cased first. */
export function isAllowedSource(path: string): boolean {
  return ALLOWED_EXTENSIONS.has(extname(path).toLowerCase());
}

/**
 * Read one file through the external channel.
 *
 * Same content shape as `readFile` so the viewer needs no second renderer:
 * `text`, `binary` or `too-large`, never an error page for a file that merely
 * cannot be shown.
 */
export async function readExternalFile(
  candidate: unknown,
  repoRoots: Array<string | null>,
  goRoots: GoRoots,
): Promise<ExplorerResult<{ file: ExplorerExternalFile }>> {
  const home = await classifyExternal(candidate, repoRoots, goRoots);
  if ("ok" in home) return home;

  const info = await stat(home.root).catch(() => null);
  // `stat` before the allowlist so a directory is reported as "not a file"
  // rather than as "not a source kind" — the reader asked for a directory that
  // has no extension, and the wrong message would send them hunting.
  if (!info?.isFile()) return failure("not-found");
  if (!isAllowedSource(home.root)) return failure("denied", home.root);

  try {
    if (info.size > MAX_EXTERNAL_BYTES) {
      return {
        ok: true,
        file: {
          path: home.root,
          origin: home.origin,
          content: { kind: "too-large", size: info.size },
        },
      };
    }

    const buffer = await readFile(home.root);
    const head = buffer.subarray(0, BINARY_SNIFF_BYTES);
    const content: ExplorerFileContent = head.includes(0)
      ? { kind: "binary", size: info.size }
      : { kind: "text", text: buffer.toString("utf8"), size: info.size, truncated: false };

    return { ok: true, file: { path: home.root, origin: home.origin, content } };
  } catch {
    return failure("not-found");
  }
}

// --- Go roots -------------------------------------------------------------

let cachedGoRoots: Promise<GoRoots> | null = null;

/**
 * Ask the toolchain where its roots are, once per process.
 *
 * `go env` is the only reliable answer: `GOROOT`/`GOPATH` are not exported in
 * the environment on a normal Windows install, and `GOMODCACHE` is derived from
 * `GOPATH` in a way that has changed across releases. The fallbacks exist so a
 * missing `go` degrades to "no stdlib jumps" instead of "no jumps at all".
 */
export async function discoverGoRoots(): Promise<GoRoots> {
  if (!cachedGoRoots) cachedGoRoots = readGoRoots();
  return cachedGoRoots;
}

/** Test hook: forget the cached answer (a test may point `GOROOT` elsewhere). */
export function resetGoRootsCache(): void {
  cachedGoRoots = null;
}

async function readGoRoots(): Promise<GoRoots> {
  const fromEnv = (key: string): string | null => {
    const value = process.env[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };

  try {
    const stdout = await new Promise<string>((resolvePromise, reject) => {
      execFile(
        "go",
        ["env", "GOROOT", "GOMODCACHE"],
        {
          timeout: GO_ENV_TIMEOUT_MS,
          windowsHide: true,
          // gopls is started with the same flag; `go env` itself does not write,
          // but the environment is shared and this keeps the intent in one place.
          env: { ...process.env, GOFLAGS: appendFlag(process.env.GOFLAGS, "-mod=readonly") },
        },
        (error, output) => (error ? reject(error) : resolvePromise(String(output))),
      );
    });
    const [goroot, modcache] = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return { goroot: goroot ?? fromEnv("GOROOT"), modcache: modcache ?? fromEnv("GOMODCACHE") };
  } catch {
    const gopath = fromEnv("GOPATH") ?? join(homedir(), "go");
    return { goroot: fromEnv("GOROOT"), modcache: fromEnv("GOMODCACHE") ?? join(gopath, "pkg", "mod") };
  }
}

/** `GOFLAGS` is a space-separated list; do not duplicate the flag. */
function appendFlag(current: string | undefined, flag: string): string {
  if (!current) return flag;
  return current.includes(flag) ? current : `${current} ${flag}`;
}

import { readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

/**
 * Where a Go module actually lives, given a file inside a task checkout.
 *
 * This exists because a task worktree is *not* a Go module. A task runs in
 * `.../workdir`, which holds the agent's scratch files and one or more cloned
 * repositories; the `go.work` sits two levels down, inside the checkout. Asking
 * gopls to index `workdir` itself produces a server that starts, answers every
 * request with an empty result and logs "no packages" — indistinguishable, from
 * the window, from a server that is merely slow. The first version of this
 * feature did exactly that and every Go file came back with no outline and no
 * definitions.
 *
 * So the root is resolved from the *file*: walk up to the nearest `go.work` /
 * `go.mod` (what the Go toolchain itself would do), and only if no ancestor has
 * one — a file outside any module, or the window root itself — look one level
 * down for a checkout that does.
 */

/** The two files that make a directory a Go workspace. `go.work` wins: it is
 * the multi-module form and is what gopls wants when both are present. */
const WORKSPACE_FILES = ["go.work", "go.mod"];

/** Deep enough for a file nested six packages down, and bounded by `stopAt`. */
const MAX_ANCESTOR_DEPTH = 24;

/** Descendant search depth: repo → module → module/service. */
const MAX_DESCENDANT_DEPTH = 3;

/** Directories that never contain the module the reader is looking at. */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".pnpm-store",
  "vendor",
  "dist",
  "build",
  "target",
  "temp",
  ".cache",
  "__pycache__",
]);

export type GoRootOrigin = {
  root: string;
  /** `ancestor` = the module contains the file; `descendant` = a checkout under the window root. */
  via: "ancestor" | "descendant";
};

/**
 * Lexical + realpath containment. The renderer sends the absolute path of the
 * file it wants symbols for, so it has to be proven to sit under the directory
 * this window was registered with before it can steer a server's root.
 */
export function isInsideRoot(root: string, candidate: string): boolean {
  if (!isAbsolute(candidate)) return false;
  const normalizedRoot = resolve(root);
  const normalized = resolve(candidate);
  return normalized === normalizedRoot || normalized.startsWith(normalizedRoot + sep);
}

/**
 * Nearest ancestor of `startDir` that declares the Go workspace, or null.
 *
 * `go.work` beats a nearer `go.mod`: this repo is a `go.work` with seven modules
 * under `apps/`, and rooting gopls at one module makes a jump into a sibling
 * module fail with "no definition". Go's own tooling reads the workspace file
 * the same way, so the server gets the root the command line would.
 *
 * `stopAt` bounds the walk to the window's own directory — without it a stray
 * `go.work` above the worktree (a developer's home directory, say) would
 * silently become the root and index the wrong tree.
 */
export async function goWorkspaceAncestor(startDir: string, stopAt?: string): Promise<string | null> {
  let current = await asDirectory(startDir);
  const boundary = stopAt ? resolve(stopAt) : null;
  let moduleDir: string | null = null;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const files = await workspaceFiles(current);
    if (files.has("go.work")) return realpath(current).catch(() => current);
    if (!moduleDir && files.has("go.mod")) moduleDir = await realpath(current).catch(() => current);
    if (boundary && resolve(current) === boundary) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return moduleDir;
}

/**
 * A checkout under `startDir` that holds `go.work` / `go.mod`.
 *
 * Breadth-first and depth-limited: a task worktree holds one or two clones, and
 * the first module found is the one the reader's file belongs to in every
 * layout that exists today. `go.work` at the top is preferred over a `go.mod`
 * found deeper, because a workspace file is the deliberate declaration.
 */
export async function goWorkspaceDescendant(startDir: string): Promise<string | null> {
  // Two passes: a workspace file anywhere in the first few levels beats a module
  // found earlier in the walk, for the same reason as above.
  for (const file of WORKSPACE_FILES) {
    const found = await findBelow(await asDirectory(startDir), file);
    if (found) return found;
  }
  return null;
}

async function findBelow(startDir: string, fileName: string): Promise<string | null> {
  let level = [startDir];
  for (let depth = 0; depth < MAX_DESCENDANT_DEPTH && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const directory of level) {
      if ((await workspaceFiles(directory)).has(fileName)) {
        return realpath(directory).catch(() => directory);
      }
      for (const child of await subdirectories(directory)) next.push(child);
    }
    level = next;
  }
  return null;
}

/**
 * The root a Go server should be started on for `filePath`, falling back to the
 * window root when the file names no module (a `.go` snippet outside any
 * checkout, or a path that no longer exists).
 */
export async function resolveGoRoot(
  filePath: string | null,
  windowRoot: string,
): Promise<GoRootOrigin | null> {
  // Every ancestor walk is bounded by the window root: a module outside this
  // task must never become the root of this task's server.
  if (filePath && isInsideRoot(windowRoot, filePath)) {
    const ancestor = await goWorkspaceAncestor(filePath, windowRoot);
    if (ancestor) return { root: ancestor, via: "ancestor" };
  }
  const ancestor = await goWorkspaceAncestor(windowRoot, windowRoot);
  if (ancestor) return { root: ancestor, via: "ancestor" };
  const descendant = await goWorkspaceDescendant(windowRoot);
  if (descendant) return { root: descendant, via: "descendant" };
  return null;
}

async function asDirectory(path: string): Promise<string> {
  // A file path is the common input (that is the whole point), a missing path is
  // usually a file that moved, and the window root is a directory. A stat
  // decides; the fallback assumes a file, which is the harmless direction — one
  // directory level of walking that finds nothing.
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ? path : dirname(path);
}

async function workspaceFiles(directory: string): Promise<Set<string>> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
  if (!entries) return new Set();
  return new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
}

async function subdirectories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(".") && !SKIPPED_DIRECTORIES.has(name))
    .map((name) => join(directory, name));
}

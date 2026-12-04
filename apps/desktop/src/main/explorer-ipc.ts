import { execFile, spawn } from "node:child_process";
import { readdir, readFile, rm, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import {
  EXPLORER_ABSOLUTE_PATH_CHANNEL,
  EXPLORER_BLAME_CHANNEL,
  EXPLORER_BRANCH_STATE_CHANNEL,
  EXPLORER_CLASSIFY_CHANNEL,
  EXPLORER_COMMIT_CHANNEL,
  EXPLORER_COMMIT_FILES_CHANNEL,
  EXPLORER_CREATE_ENTRY_CHANNEL,
  EXPLORER_DELETE_ENTRY_CHANNEL,
  EXPLORER_FILE_HISTORY_CHANNEL,
  EXPLORER_FILE_PAIR_AT_CHANNEL,
  EXPLORER_FILE_PAIR_CHANNEL,
  EXPLORER_GIT_LOG_CHANNEL,
  EXPLORER_GIT_STATUS_CHANNEL,
  EXPLORER_LIST_FILES_CHANNEL,
  EXPLORER_READ_BYTES_CHANNEL,
  EXPLORER_READ_EXTERNAL_CHANNEL,
  EXPLORER_READ_FILE_CHANNEL,
  EXPLORER_RENAME_ENTRY_CHANNEL,
  EXPLORER_REPOS_CHANNEL,
  EXPLORER_ROOT_INFO_CHANNEL,
  EXPLORER_SEARCH_CANCEL_CHANNEL,
  EXPLORER_SEARCH_CHANNEL,
  EXPLORER_SEARCH_PROGRESS_CHANNEL,
  EXPLORER_SHOW_IN_FOLDER_CHANNEL,
  EXPLORER_STAGE_CHANNEL,
  EXPLORER_UNSTAGE_CHANNEL,
  EXPLORER_WRITE_FILE_CHANNEL,
  type ExplorerChangeSet,
  type ExplorerBranchState,
  type ExplorerBlame,
  type ExplorerCommit,
  type ExplorerExternalFile,
  type ExplorerFailure,
  type ExplorerFileBytes,
  type ExplorerFileContent,
  type ExplorerFileEntry,
  type ExplorerFilePair,
  type ExplorerLocation,
  type ExplorerRepoEntry,
  type ExplorerResult,
  type ExplorerRootInfo,
  type ExplorerSearchFile,
  type ExplorerSearchMatch,
  type ExplorerSearchProgress,
  type ExplorerSearchResult,
  type ExplorerTarget,
} from "../shared/explorer-api";
import {
  parseCommitLog,
  parseLeftRightCount,
  parseNameStatus,
  parseNumstat,
  parsePorcelain,
  parseSubmoduleStatus,
} from "./explorer-git-parse";
import { parseBlamePorcelain } from "./blame-parse";
import { existingDirectory, failure, resolveInside } from "./explorer-paths";
import { createEntry, normaliseNewPath, renameEntry, writeTextFile } from "./explorer-write";
import { classifyExternal, discoverGoRoots, readExternalFile } from "./explorer-external";
import {
  buildRipgrepArgs,
  resolveRipgrepBinary,
  RipgrepJsonParser,
  type RipgrepFileHit,
} from "./ripgrep";

/**
 * Filesystem and git access for task explorer windows.
 *
 * The security model is "the root belongs to the window": `registerExplorerRoots`
 * records the two directories a window was opened on, keyed by its
 * `webContents.id`, and every request resolves against that record. A renderer
 * never supplies an absolute path, so it cannot reach outside the task it was
 * opened for even though the renderer itself runs with `webSecurity: false`.
 *
 * Read-mostly by construction: the read channels cannot write, and every
 * write-shaped channel (`write-file`, `create-entry`, `rename-entry`,
 * `delete-entry`, `stage`, `unstage`, `commit`) resolves the window's own root
 * first and refuses an absolute path from the renderer. There is exactly one
 * place that decides "inside the task directory", and it is `resolveInside`.
 */

export type ExplorerRoots = {
  worktree: string | null;
  project: string | null;
  branch: string | null;
};

const rootsByWindow = new Map<number, ExplorerRoots>();

export function registerExplorerRoots(webContentsId: number, roots: ExplorerRoots): void {
  rootsByWindow.set(webContentsId, roots);
}

export function unregisterExplorerRoots(webContentsId: number): void {
  rootsByWindow.delete(webContentsId);
}

/**
 * Ceiling for `listFiles`.
 *
 * This is the tree's whole model, so it has to clear a real monorepo: the
 * checkout this was measured on holds 11 505 tracked files, and the old 5 000
 * cap silently hid `apps/`'s siblings — the tree looked truncated for no reason
 * the reader could see. 20 000 paths is ~1.5 MB of JSON, which one IPC message
 * carries comfortably; the tree virtualises by expansion, so it costs no DOM.
 */
const MAX_LISTED_FILES = 20_000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8_192;
/**
 * Ceiling for `readFileBytes`. The bytes are copied to the renderer inside one
 * IPC message, so this is a memory bound, not a policy: a 200 MB video would
 * allocate twice (Node buffer + renderer Blob) and freeze both processes while
 * the message is serialised. Files above it get a message naming the size.
 */
const MAX_BYTES_BYTES = 32 * 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Search ceilings.
 *
 * The walk is synchronous-by-file and the whole result crosses one IPC message,
 * so the numbers are a memory/latency bound rather than a policy: 2 000 hits is
 * already more rows than anyone scrolls, and 200 files is what VS Code shows
 * before its "open in editor" hint.
 */
const MAX_SEARCH_RESULT_FILES = 200;
const MAX_SEARCH_MATCHES = 2_000;
const MAX_SEARCH_MATCHES_PER_FILE = 200;
/** Files above this are skipped: a bundle or a lockfile is never what is meant. */
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
const SEARCH_CONCURRENCY = 8;

/**
 * Extension → MIME for the kinds `readFileBytes` serves. Deliberately a table
 * and not a dependency: the set is closed (browsers only decode what they have
 * a demuxer for) and a wrong answer here costs a decode failure, not a crash.
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  // Images
  png: "image/png",
  jpg: "image/jpeg",
  jpe: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  // Documents
  pdf: "application/pdf",
  // Video
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  ogv: "video/ogg",
  // Audio
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  opus: "audio/opus",
};

function mimeTypeFor(path: string): string {
  const base = path.toLowerCase().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  // `application/octet-stream` is what an unknown extension gets: the elements
  // that consume these bytes fail visibly rather than guessing a decoder.
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

function ok<T extends object>(value: T): ExplorerResult<T> {
  return Object.assign({ ok: true as const }, value);
}

// --- git ------------------------------------------------------------------

/**
 * Windows GUI launches inherit an edited PATH (`main/index.ts:141-143` notes the
 * same hazard for spawning), so `git` is not guaranteed to resolve. Probe the
 * installer default locations once and cache whichever answers.
 */
function gitCandidates(): string[] {
  if (process.platform !== "win32") return ["git"];
  return [
    "git",
    "C:\\Program Files\\Git\\cmd\\git.exe",
    "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
  ];
}

let cachedGitBinary: string | null = null;

function runBinary(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = GIT_TIMEOUT_MS,
  maxBuffer = GIT_MAX_BUFFER,
): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      bin,
      args,
      { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: null },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolvePromise(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout), "utf8"));
      },
    );
  });
}

async function resolveGitBinary(): Promise<string | null> {
  if (cachedGitBinary) return cachedGitBinary;
  for (const candidate of gitCandidates()) {
    try {
      await runBinary(candidate, ["--version"], process.cwd(), 5_000, 1024 * 1024);
      cachedGitBinary = candidate;
      return candidate;
    } catch {
      // Probe the next candidate.
    }
  }
  return null;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const bin = await resolveGitBinary();
  if (!bin) throw new Error("git_not_found");
  const stdout = await runBinary(bin, args, cwd);
  return stdout.toString("utf8");
}

/**
 * Blob output must not go through `toString("utf8")` on the way in: a binary
 * file would be silently mangled into replacement characters and then look like
 * a text file full of U+FFFD. Read raw, sniff, then decode.
 */
async function gitBuffer(cwd: string, args: string[]): Promise<Buffer> {
  const bin = await resolveGitBinary();
  if (!bin) throw new Error("git_not_found");
  return runBinary(bin, args, cwd);
}

// --- root + path containment ---------------------------------------------

async function rootsForWindow(event: IpcMainInvokeEvent): Promise<ExplorerRoots | null> {
  if (!BrowserWindow.fromWebContents(event.sender)) return null;
  return rootsByWindow.get(event.sender.id) ?? null;
}

/**
 * The repository id a request names, taken from its options argument.
 *
 * Kept as a separate reader because every channel takes a different shape of
 * options (`{ base }`, `{ limit }`, …) and the repository is orthogonal to all
 * of them.
 */
function repoIdOf(options: unknown): string | null {
  if (!options || typeof options !== "object") return null;
  const value = (options as { repoId?: unknown }).repoId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Case- and separator-insensitive comparison, for git's forward-slash paths. */
function samePath(left: string, right: string): boolean {
  const normalise = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  const a = normalise(left);
  const b = normalise(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export type ResolvedTarget = { root: string; target: ExplorerTarget; repoId: string | null };

async function rootForTarget(
  roots: ExplorerRoots,
  target: unknown,
  repoId: string | null = null,
): Promise<ResolvedTarget | ExplorerFailure> {
  // Anything that is not an explicit "project" request falls back to the
  // worktree, so a malformed argument can never reach the project directory.
  const kind: ExplorerTarget = target === "project" ? "project" : "worktree";
  const candidate = kind === "project" ? roots.project : roots.worktree;
  if (!candidate) return failure("no-root", `Target ${kind} has no directory`);
  const base = await existingDirectory(candidate);
  if (!base) return failure("not-a-directory", `${candidate} is gone`);

  if (repoId === null || repoId === "root") return { root: base, target: kind, repoId };

  // Repository ids are addresses the main process minted, not paths: only the
  // two prefixes `repos()` emits are accepted, and the result is re-checked for
  // containment so a crafted id cannot reach another directory.
  const relative = repoId.startsWith("dir:")
    ? repoId.slice("dir:".length)
    : repoId.startsWith("sub:")
      ? repoId.slice("sub:".length)
      : null;
  if (!relative) return failure("outside-root", `Unknown repository ${repoId}`);

  const inside = await resolveInside(base, relative);
  if (typeof inside !== "string") return inside;
  const dir = await existingDirectory(inside);
  if (!dir) return failure("not-a-directory", `${inside} is gone`);
  return { root: dir, target: kind, repoId };
}

/**
 * Resolve `target` + `repoId` against the roots this window was opened on.
 *
 * Exported for the language-server channel: attaching gopls to a directory the
 * window does not own would be the same escape the explorer's own channels
 * refuse, and a second copy of the containment logic is a second place to get
 * it wrong.
 */
export async function resolveWindowRoot(
  event: IpcMainInvokeEvent,
  target: unknown,
  repoId: string | null,
): Promise<ResolvedTarget | ExplorerFailure> {
  const roots = await rootsForWindow(event);
  if (!roots) return failure("no-root", "Window has no registered roots");
  return rootForTarget(roots, target, repoId);
}

/**
 * `target` relative to `root`, in git's forward-slash form, or null when it is
 * outside. Windows compares case-insensitively, so a differently-cased drive
 * letter must not make a file look external.
 */
function relativeInside(root: string | null, target: string): string | null {
  if (!root) return null;
  const value = relative(root, target);
  if (!value || value.startsWith("..") || value.includes(`..${sep}`) || /^[A-Za-z]:/.test(value)) {
    return null;
  }
  return value.split(sep).join("/");
}

// --- collectors -----------------------------------------------------------

async function headCommit(root: string): Promise<string | null> {
  try {
    const sha = (await git(root, ["rev-parse", "--verify", "HEAD"])).trim();
    return sha || null;
  } catch {
    return null;
  }
}

/**
 * Locate the baseline commit a task branch was cut from. The daemon writes a
 * fixed message (`local_worktree.go:843-850`) with three possible suffixes, and
 * several tasks can share one parent, so the search has to be scoped to the
 * branch's *own* commits: the fork point with HEAD bounds them, and the daemon
 * commits the baseline immediately after cutting the branch, so the oldest
 * match after that point is the one this task started from.
 *
 * Scoping matters because a finished task's baseline stays in the repository and
 * is merged into the project branch. A "most recent baseline anywhere" search
 * would hand the next task a stale base and its diff would swallow everything
 * merged since. When the branch has own commits but none of them is a baseline,
 * there is no baseline for it at all — fall to `merge-base` rather than reaching
 * back into merged history.
 */
async function resolveBaseline(
  root: string,
  branch: string,
): Promise<{ base: string | null; strategy: ExplorerChangeSet["baseStrategy"] }> {
  const baselinesIn = async (range: string[]): Promise<string[]> => {
    try {
      const out = await git(root, [
        "log",
        "-F",
        "--grep=chore(agent): baseline",
        "--reverse",
        "--format=%H",
        ...range,
      ]);
      return out
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      // Branch may not exist locally, or HEAD is unborn.
      return [];
    }
  };

  let mergeBase: string | null = null;
  try {
    mergeBase = (await git(root, ["merge-base", branch, "HEAD"])).trim() || null;
  } catch {
    mergeBase = null;
  }

  if (mergeBase) {
    const ownCommits = await git(root, ["rev-list", `${mergeBase}..${branch}`])
      .then((out) => out.split("\n").filter((line) => line.trim()).length)
      .catch(() => 0);
    if (ownCommits > 0) {
      const own = await baselinesIn([`${mergeBase}..${branch}`]);
      if (own.length > 0) return { base: own[0], strategy: "baseline" };
      return { base: mergeBase, strategy: "merge-base" };
    }
  }

  // HEAD sits on the branch itself (or the range is empty), so the whole history
  // is the branch's own story.
  const all = await baselinesIn([branch]);
  if (all.length > 0) return { base: all[0], strategy: "baseline" };
  if (mergeBase) return { base: mergeBase, strategy: "merge-base" };
  return { base: null, strategy: "none" };
}

async function collectWorktreeChanges(root: string): Promise<ExplorerChangeSet> {
  // Read first, because whether `HEAD` exists decides whether a numstat diff is
  // even a meaningful question: an unborn branch has no tree to compare against,
  // and treating that `git diff` failure as "no changes" would be right by
  // accident. Every *other* failure is a real one and must not be swallowed —
  // an index lock or a corrupt object used to render as a clean working tree,
  // which is the opposite of the truth.
  const head = await headCommit(root);
  const [statusOut, numstatOut] = await Promise.all([
    git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    head ? git(root, ["diff", "--numstat", "-z", "HEAD"]) : Promise.resolve(""),
  ]);

  const statuses = parsePorcelain(statusOut);
  const totals = parseNumstat(numstatOut);
  const entries: ExplorerFileEntry[] = statuses.map((entry) => {
    const total = totals.get(entry.path);
    // `XY`: X is the index against HEAD, Y the worktree against the index. The
    // renderer groups by them (Staged Changes / Changes), so both are kept even
    // though `status` stays a single letter for the badges.
    const index = entry.status.charAt(0) || " ";
    const worktree = entry.status.charAt(1) || " ";
    return {
      path: entry.path,
      status: index.trim() || worktree.trim() || null,
      additions: total?.additions ?? null,
      deletions: total?.deletions ?? null,
      untracked: entry.status === "??",
      indexStatus: index,
      worktreeStatus: worktree,
    };
  });

  return { entries, truncated: false, base: head, baseStrategy: head ? "head" : "none" };
}

async function collectBranchChanges(root: string, branch: string): Promise<ExplorerChangeSet> {
  const { base, strategy } = await resolveBaseline(root, branch);
  if (!base) return { entries: [], truncated: false, base: null, baseStrategy: "none" };

  const range = `${base}..${branch}`;
  // No `.catch(() => "")` here: a diff that fails against a commit we just
  // resolved means the repository is in a state the reader has to be told about
  // (dubious ownership, a missing object, a locked index). Emptying the list
  // instead made "this branch changed nothing" out of "git refused to answer".
  const [nameStatusOut, numstatOut] = await Promise.all([
    git(root, ["diff", "--name-status", "-z", range]),
    git(root, ["diff", "--numstat", "-z", range]),
  ]);

  const totals = parseNumstat(numstatOut);
  return {
    entries: parseNameStatus(nameStatusOut, totals),
    truncated: false,
    base,
    baseStrategy: strategy,
  };
}

// --- history, graph and repositories -------------------------------------

const DEFAULT_LOG_LIMIT = 100;
const DEFAULT_HISTORY_LIMIT = 50;
const MAX_LOG_LIMIT = 500;

/**
 * One record per commit: hash, short hash, author, ISO date, subject,
 * decorations, parents. Fields are separated by 0x1f — see
 * `parseCommitLog` for why a tab or a pipe will not do.
 */
const COMMIT_FORMAT = "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D%x1f%P";

function clampLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(MAX_LOG_LIMIT, Math.max(1, parsed));
}

async function currentBranch(root: string): Promise<string | null> {
  try {
    const name = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    // An unborn branch reports `HEAD`; there is no name to show yet.
    return name && name !== "HEAD" ? name : null;
  } catch {
    return null;
  }
}

/** Uncommitted entry count, or null when git cannot read the directory. */
async function countPending(root: string): Promise<number | null> {
  try {
    // `-uall`, not `-unormal`: the badge sits next to a list that expands
    // untracked directories into their files, and a badge that says 1 while the
    // list shows 40 is a bug the reader has to debug.
    const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    // Parsed rather than counted: a rename occupies two NUL records but is one
    // changed file.
    return parsePorcelain(out).length;
  } catch {
    return null;
  }
}

async function collectLog(
  root: string,
  limit: number,
): Promise<{ commits: ExplorerCommit[]; branch: string | null; truncated: boolean }> {
  const [out, branch] = await Promise.all([
    // One extra record tells us whether to say "truncated" without a second
    // `rev-list --count` pass.
    git(root, ["log", "-n", String(limit + 1), COMMIT_FORMAT]).catch(() => ""),
    currentBranch(root),
  ]);
  const commits = parseCommitLog(out);
  const truncated = commits.length > limit;
  return { commits: truncated ? commits.slice(0, limit) : commits, branch, truncated };
}

/**
 * Run git and answer null instead of throwing.
 *
 * The three-way split asks questions git refuses to answer in ordinary
 * situations — a branch with no upstream, a repository with no remote, a
 * detached HEAD. Those are states to describe, not failures, so each probe
 * degrades to "that range is empty" and the caller decides what to say.
 */
async function gitQuiet(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** A commit range, newest first, capped: `limit + 1` records reveal truncation. */
async function logRange(
  root: string,
  range: string | null,
  limit: number,
): Promise<{ commits: ExplorerCommit[]; truncated: boolean }> {
  const out = await git(
    root,
    ["log", "-n", String(limit + 1), COMMIT_FORMAT, ...(range ? [range] : [])],
  ).catch(() => "");
  const commits = parseCommitLog(out);
  const truncated = commits.length > limit;
  return { commits: truncated ? commits.slice(0, limit) : commits, truncated };
}

/**
 * The ref this branch most likely merges into: `origin/HEAD` (the clone's
 * default branch) with two fallbacks for repositories that never ran
 * `remote set-head` or renamed the branch by hand.
 *
 * Needed because the fork point with the *upstream* is the wrong baseline for
 * "branch-only commits": once everything is pushed, HEAD and `@{upstream}` are
 * the same commit, their merge-base is HEAD, and `base..@{upstream}` is empty —
 * the section would go blank exactly when the reader most wants to see it.
 * Forking from the default branch instead keeps those commits listed until the
 * branch is merged, which is the "本分支专有" semantics being asked for.
 */
async function defaultBranchRef(root: string): Promise<string | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master"]) {
    if (await gitQuiet(root, ["rev-parse", "--verify", "--quiet", ref])) return ref;
  }
  return null;
}

/**
 * The branch's three commit classes, as the source-control view shows them.
 *
 * Read-only and fetch-free on purpose: `@{upstream}` is a local ref, so a
 * repository that has not been fetched shows the state as of the last fetch
 * rather than blocking the panel on the network. The upstream name travels with
 * the answer so the header can say `origin/ework-112` and the reader can tell.
 */
async function collectBranchState(root: string, limit: number): Promise<ExplorerBranchState> {
  const branch = await currentBranch(root);
  // Detached HEAD has no upstream to be ahead of; reporting "nothing unpushed"
  // would be a lie, so no ranges are offered at all and the view falls back to
  // the plain graph.
  if (!branch) {
    return {
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      base: null,
      unpushed: [],
      pushedOnBranch: [],
      truncated: false,
    };
  }

  const [upstream, defaultRef] = await Promise.all([
    gitQuiet(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    defaultBranchRef(root),
  ]);

  // Where this branch's own work starts. Falling back to the upstream keeps a
  // repository without a recognisable default branch usable; the pushed list is
  // then empty while in sync, which the view states rather than guesses around.
  const base = await gitQuiet(root, ["merge-base", "HEAD", defaultRef ?? upstream ?? "HEAD"]);

  if (!upstream) {
    // Never pushed: every local commit is unpushed. `base` still bounds the
    // list, so the section shows this branch's own work instead of the
    // repository's whole history.
    const range = base ? `${base}..HEAD` : "HEAD";
    const [countOut, unpushed] = await Promise.all([
      // The full count, not the capped list length: the header number is what
      // tells the reader how much is sitting on their machine.
      gitQuiet(root, ["rev-list", "--count", range]),
      logRange(root, base ? `${base}..HEAD` : null, limit),
    ]);
    const ahead = countOut ? Number.parseInt(countOut, 10) : NaN;
    return {
      branch,
      upstream: null,
      ahead: Number.isFinite(ahead) ? ahead : unpushed.commits.length,
      behind: 0,
      base,
      unpushed: unpushed.commits,
      pushedOnBranch: [],
      truncated: unpushed.truncated,
    };
  }

  const [countsOut, unpushed, pushedOnBranch] = await Promise.all([
    gitQuiet(root, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]),
    logRange(root, "@{upstream}..HEAD", limit),
    // Without a fork point there is no way to separate "this branch's push"
    // from "the remote's own commits", so the section stays empty rather than
    // claiming the upstream's whole history was authored here.
    base ? logRange(root, `${base}..@{upstream}`, limit) : Promise.resolve({ commits: [], truncated: false }),
  ]);

  const counts = countsOut ? parseLeftRightCount(countsOut) : { ahead: 0, behind: 0 };
  return {
    branch,
    upstream,
    ahead: counts.ahead,
    behind: counts.behind,
    base,
    unpushed: unpushed.commits,
    pushedOnBranch: pushedOnBranch.commits,
    truncated: unpushed.truncated || pushedOnBranch.truncated,
  };
}

async function collectFileHistory(
  root: string,
  path: string,
  limit: number,
): Promise<{ revisions: ExplorerCommit[]; truncated: boolean }> {  // `--follow` tracks the file across renames, which is what a reader expects
  // from a timeline; it only accepts a single pathspec, hence no other filters.
  const out = await git(root, [
    "log",
    "--follow",
    "-n",
    String(limit + 1),
    COMMIT_FORMAT,
    "--",
    path,
  ]).catch(() => "");
  const revisions = parseCommitLog(out);
  const truncated = revisions.length > limit;
  return { revisions: truncated ? revisions.slice(0, limit) : revisions, truncated };
}

/**
 * Which commit last touched each line, for the inline annotation.
 *
 * No `.catch(() => "")` here, deliberately: an empty answer would render as "no
 * annotations at all", which reads as the feature being broken. A failure
 * returns a failure reason and the viewer says "无法读取作者信息" instead.
 *
 * `--line-porcelain` rather than `--porcelain` because the renderer wants one
 * record per line; the extra bytes are the size of one file's history, not of
 * the repository's. The output is capped by the parser, not by `-L`, so the
 * ceiling applies to what came back rather than to a line range the caller
 * would have to guess.
 */
async function collectBlame(root: string, path: string): Promise<ExplorerBlame> {
  const out = await git(root, ["blame", "--line-porcelain", "--", path]);
  return parseBlamePorcelain(out);
}

/**
 * Files one commit touched, with line counts, for the graph's expandable row.
 *
 * Diffed against the **first parent** rather than through `git show`: a merge
 * commit has no diff of its own, so `git show` prints an empty file list and the
 * expanded row reads as "this merge changed nothing" — wrong for every PR merge
 * in the repository. For an ordinary commit the two are the same output.
 *
 * A root commit has no parent, so the diff fails and the `git show --format=`
 * fallback runs; both print the `--name-status`/`--numstat` shapes the existing
 * parsers already handle.
 */
async function collectCommitFiles(root: string, rev: string): Promise<ExplorerFileEntry[]> {
  let [nameStatusOut, numstatOut] = await Promise.all([
    git(root, ["diff", "--name-status", "-z", `${rev}^1`, rev]).catch(() => ""),
    git(root, ["diff", "--numstat", "-z", `${rev}^1`, rev]).catch(() => ""),
  ]);
  if (!nameStatusOut) {
    [nameStatusOut, numstatOut] = await Promise.all([
      git(root, ["show", "--name-status", "-z", "--format=", rev]).catch(() => ""),
      git(root, ["show", "--numstat", "-z", "--format=", rev]).catch(() => ""),
    ]);
  }
  return parseNameStatus(nameStatusOut, parseNumstat(numstatOut));
}

/**
 * Is this directory itself the top of a working tree?
 *
 * `rev-parse --show-toplevel` alone is not enough: run inside a plain
 * subdirectory of a repository it answers with the parent, which would make
 * every task directory look like a checkout of whatever encloses it.
 */
async function isRepoRoot(dir: string): Promise<boolean> {
  try {
    const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    return top.length > 0 && samePath(top, dir);
  } catch {
    return false;
  }
}

/**
 * Directories one level down that hold a `.git` (a directory for an ordinary
 * clone, a file for a `git worktree`).
 *
 * Dot-directories are skipped: the task directory's own metadata (`.multica`,
 * `.opencode`) lives there, and a repository is not named that way in practice.
 */
async function checkoutChildren(base: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }

  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    try {
      await stat(join(base, entry.name, ".git"));
      names.push(entry.name);
    } catch {
      // Not a checkout — an ordinary folder next to one.
    }
  }
  return names.sort((left, right) => left.localeCompare(right));
}

// --- file listing ---------------------------------------------------------

/**
 * Directories a plain listing skips. Only the two that would otherwise drown
 * the tree: git's own object store, and an installed dependency tree.
 */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);

/**
 * Files under a directory that is not a repository.
 *
 * `git ls-files` is the right answer for a checkout — it honours `.gitignore`
 * in one call — but a task directory without a repository (`workdir` while the
 * checkout sits in a child, or a task with no repository at all) makes it fail,
 * and the explorer used to show "failed to load" for a directory full of files.
 * Reading the directory is the fallback; symlinks are not followed, so a link
 * loop cannot turn this into an infinite walk.
 */
async function listFilesFromDisk(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];

  const walk = async (dir: string, prefix: string): Promise<void> => {
    if (files.length > MAX_LISTED_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length > MAX_LISTED_FILES) return;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        await walk(join(dir, entry.name), relative);
      } else if (entry.isFile()) {
        files.push(relative);
      }
    }
  };

  await walk(root, "");
  files.sort();
  const truncated = files.length > MAX_LISTED_FILES;
  return { files: truncated ? files.slice(0, MAX_LISTED_FILES) : files, truncated };
}

// --- full-text search -----------------------------------------------------

/**
 * Paths a search reads.
 *
 * `git ls-files` gives the ignored-file filtering for free and is the right
 * list for a checkout; a plain task directory falls back to the walk. Unlike
 * `listFiles` this does not cap at `MAX_LISTED_FILES`: the search applies its
 * own, much smaller, result ceiling and cutting the candidate list first would
 * silently make some files unsearchable.
 */
async function searchablePaths(root: string): Promise<string[]> {
  try {
    const stdout = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    return stdout.split("\0").filter(Boolean);
  } catch {
    return (await listFilesFromDisk(root)).files;
  }
}

/** `**` / `*` / `?` → a regex fragment; everything else is taken literally. */
function globFragment(glob: string): string {
  let out = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        // `**/` also matches "no directory at all", as it does in VS Code.
        if (glob[index + 1] === "/") {
          index += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  return out;
}

/**
 * Comma-separated globs → one matcher, or null when the box is empty.
 *
 * A pattern without a slash also matches at any depth, which is what `*.ts`
 * means in VS Code's include box; one with a slash is anchored at the root.
 */
function globListMatcher(list: string | undefined): RegExp | null {
  if (!list) return null;
  const patterns = list
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (patterns.length === 0) return null;
  const sources = patterns.map((pattern) => {
    const body = globFragment(pattern);
    return pattern.includes("/") ? body : `(?:.*/)?${body}`;
  });
  return new RegExp(`^(?:${sources.join("|")})$`);
}

/**
 * Running searches, keyed by `webContentsId:requestId`.
 *
 * Cancelling is a kill, so the handle has to outlive the invoke: the reader's
 * "stop" arrives while the search handler is still awaiting the process. Keys
 * carry the sender id so one window can never stop another window's search, and
 * a cancel for an unknown key is a no-op — a search that finished a moment ago
 * is not a failure.
 */
type SearchControl = {
  cancelled: boolean;
  /** Stop the underlying work; null until the process or worker pool exists. */
  stop: (() => void) | null;
};

const searchControls = new Map<string, SearchControl>();

/** `senderId:requestId` — a window can only ever stop its own searches. */
function searchKey(event: IpcMainInvokeEvent, requestId: string): string {
  return `${event.sender.id}:${requestId}`;
}

/** How often progress is pushed. A tick per match would flood the IPC channel. */
const SEARCH_PROGRESS_INTERVAL_MS = 120;

type SearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  include?: string;
  exclude?: string;
  files?: string[];
};

/**
 * Restrict the candidate list to the reader's selection.
 *
 * `files` is a set of repository-relative paths the renderer got from the tree,
 * so they are trusted for *content* but still only ever compared — never
 * resolved — here. An empty selection is treated as "no restriction" rather
 * than "search nothing": a reader who toggles the switch with nothing selected
 * should not get a blank panel that looks like a broken search.
 */
function selectedFilter(files: string[] | undefined): Set<string> | null {
  const list = (files ?? []).filter((path) => path.length > 0);
  return list.length > 0 ? new Set(list) : null;
}

/**
 * Text search over one repository, without ripgrep.
 *
 * This is the fallback: a Windows box with `git` but no `rg` still has to be
 * able to search. It reads files in Node, so the ceilings above bound it — the
 * result of a search is a list of places to look, not an index. Options and
 * results are identical to the ripgrep path, which is what makes the engine
 * swappable.
 */
async function searchInRoot(
  root: string,
  query: string,
  options: SearchOptions,
  control: SearchControl,
): Promise<ExplorerSearchResult> {
  const body = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = options.wholeWord ? `\\b(?:${body})\\b` : body;
  const matcher = new RegExp(source, options.matchCase ? "g" : "gi");

  const include = globListMatcher(options.include);
  const exclude = globListMatcher(options.exclude);
  const only = selectedFilter(options.files);
  const candidates = (await searchablePaths(root)).filter((path) => {
    if (only && !only.has(path)) return false;
    if (include && !include.test(path)) return false;
    if (exclude && exclude.test(path)) return false;
    return true;
  });

  const files: ExplorerSearchFile[] = [];
  let scanned = 0;
  let totalMatches = 0;
  let limitHit: ExplorerSearchResult["limitHit"] = null;
  let skippedOversize = false;
  let cursor = 0;

  /**
   * Bounded pool instead of `Promise.all` over 12 000 paths: the walk is I/O
   * bound, and 8 concurrent reads keeps a spinning disk busy without opening
   * thousands of descriptors.
   *
   * The exits are checked at the top of every iteration, so a worker returns as
   * soon as the shared budget is spent — the results already collected stay
   * valid, which is what makes a cancel keep what it found.
   */
  const worker = async (): Promise<void> => {
    for (;;) {
      if (limitHit !== null || control.cancelled) return;
      const relative = candidates[cursor];
      cursor += 1;
      if (relative === undefined) return;

      const absolute = await resolveInside(root, relative);
      if (typeof absolute !== "string") continue;

      let buffer: Buffer;
      try {
        const info = await stat(absolute);
        if (!info.isFile()) continue;
        if (info.size > MAX_SEARCH_FILE_BYTES) {
          skippedOversize = true;
          continue;
        }
        buffer = await readFile(absolute);
      } catch {
        // Deleted between listing and reading, or unreadable: not a result.
        continue;
      }
      scanned += 1;
      // A NUL in the first block is the same binary signal `readFile` uses;
      // decoding one as UTF-8 would fill the previews with replacement chars.
      if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) continue;

      const lines = buffer.toString("utf8").split(/\r?\n/);
      const matches: ExplorerSearchMatch[] = [];
      let fileMatches = 0;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        matcher.lastIndex = 0;
        let hit: RegExpExecArray | null;
        while ((hit = matcher.exec(line)) !== null) {
          fileMatches += 1;
          totalMatches += 1;
          if (matches.length < MAX_SEARCH_MATCHES_PER_FILE) {
            matches.push({
              line: index + 1,
              column: hit.index + 1,
              length: hit[0].length,
              preview: line.slice(0, 400),
              // Carried so `replace` can prove the span it is about to
              // overwrite still holds what the search found.
              text: hit[0],
            });
          }
          // A zero-width match (e.g. `^` under the regex switch) would loop
          // forever: `lastIndex` must advance.
          if (hit[0].length === 0) matcher.lastIndex += 1;
          if (totalMatches >= MAX_SEARCH_MATCHES) break;
        }
        if (totalMatches >= MAX_SEARCH_MATCHES) break;
      }

      if (fileMatches > 0) files.push({ path: relative, matches, totalMatches: fileMatches });
      if (totalMatches >= MAX_SEARCH_MATCHES) limitHit = "matches";
      else if (files.length >= MAX_SEARCH_RESULT_FILES) limitHit = "files";
    }
  };

  const workers = Math.max(1, Math.min(SEARCH_CONCURRENCY, candidates.length));
  await Promise.all(Array.from({ length: workers }, worker));

  files.sort((left, right) => left.path.localeCompare(right.path));
  if (limitHit === null && skippedOversize) limitHit = "file-size";
  return {
    files,
    scanned,
    engine: "node",
    cancelled: control.cancelled,
    limitHit,
    truncated: limitHit !== null,
  };
}

/**
 * The same search, run by ripgrep.
 *
 * `--json` is what makes this streaming rather than a single blob at the end:
 * each `match` event is parsed as it arrives, so the panel fills in while the
 * disk is still being read, and every batch that reaches it is already final.
 *
 * Stopping is `child.kill()`. Reaching a ceiling kills it too — there is no
 * point letting rg read 40 000 files for hits that would be thrown away — and
 * `parser.finish()` keeps whatever the killed process had already reported.
 */
function searchWithRipgrep(
  root: string,
  binary: string,
  query: string,
  options: SearchOptions,
  control: SearchControl,
  onProgress: (files: number, matches: number, batch: ExplorerSearchFile[]) => void,
): Promise<{ files: ExplorerSearchFile[]; scanned: number; limitHit: ExplorerSearchResult["limitHit"]; cancelled: boolean }> {
  const args = buildRipgrepArgs(query, {
    matchCase: options.matchCase,
    wholeWord: options.wholeWord,
    regex: options.regex,
    include: options.include,
    exclude: options.exclude,
    files: options.files,
    maxFileBytes: MAX_SEARCH_FILE_BYTES,
  });

  const parser = new RipgrepJsonParser({
    maxFiles: MAX_SEARCH_RESULT_FILES,
    maxMatches: MAX_SEARCH_MATCHES,
    maxMatchesPerFile: MAX_SEARCH_MATCHES_PER_FILE,
  });

  return new Promise((resolvePromise, reject) => {
    // stdin is closed rather than piped: with no positional path ripgrep would
    // search stdin instead of the working directory and wait forever for input
    // that never comes. The argument vector always names a path now, and this
    // makes the failure impossible even if that ever regresses.
    const child = spawn(binary, args, {
      cwd: root,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collected: ExplorerSearchFile[] = [];
    let lastTick = Date.now();
    let settled = false;

    const kill = (): void => {
      if (!child.killed) child.kill();
    };
    control.stop = () => {
      control.cancelled = true;
      kill();
    };

    /** How much of `collected` the panel has already been given. */
    let flushed = 0;

    const absorb = (hits: RipgrepFileHit[]): void => {
      for (const hit of hits) collected.push(hit);
      if (parser.stopped) kill();
    };

    const tick = (): void => {
      const live = parser.progress;
      const batch = collected.slice(flushed);
      flushed = collected.length;
      onProgress(live.files, live.matches, batch);
    };

    const finish = (): void => {
      if (settled) return;
      settled = true;
      absorb(parser.finish());
      collected.sort((left, right) => left.path.localeCompare(right.path));
      const scanned = parser.progress.scanned;
      resolvePromise({
        files: collected,
        scanned,
        // A kill we caused is either the reader's cancel or a ceiling; a
        // `file-size` stop cannot happen here because rg filters by size
        // silently instead of reporting it.
        limitHit: control.cancelled ? null : parser.stopped ? "matches" : null,
        cancelled: control.cancelled,
      });
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      absorb(parser.push(chunk));
      const now = Date.now();
      if (now - lastTick >= SEARCH_PROGRESS_INTERVAL_MS && !settled) {
        lastTick = now;
        tick();
      }
    });

    // stderr is drained and discarded: `--no-messages` already silences the
    // ordinary noise, and a full pipe would block the child.
    child.stderr?.resume();

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.on("close", finish);
  });
}

/**
 * Text search over one repository, with whichever engine is available.
 *
 * ripgrep is preferred: it is a compiled multi-threaded searcher, so the main
 * process parses instead of scanning and a large checkout stops being a stall.
 * When no `rg` can be resolved — or the resolved one fails to start — the Node
 * walker answers the same question more slowly. `engine` on the result says
 * which one ran, so the fallback is visible instead of silent.
 */
async function searchRepository(
  root: string,
  query: string,
  options: SearchOptions,
  control: SearchControl,
  onProgress: (files: number, matches: number, batch: ExplorerSearchFile[]) => void,
): Promise<ExplorerSearchResult> {
  const binary = await resolveRipgrepBinary();
  if (binary) {
    try {
      const result = await searchWithRipgrep(root, binary, query, options, control, onProgress);
      return {
        files: result.files,
        scanned: result.scanned,
        engine: "ripgrep",
        cancelled: result.cancelled,
        limitHit: result.limitHit,
        truncated: result.limitHit !== null || result.cancelled,
      };
    } catch {
      // A binary that exists but will not start (wrong architecture, blocked by
      // policy) must not turn into "search is broken": fall through.
    }
  }
  return searchInRoot(root, query, options, control);
}

/**
 * Every repository the target directory holds.
 *
 * The daemon checks a task's repository out at `workdir/<repo>` and leaves
 * `workdir` itself a plain directory, so "the root is the repository" is only
 * one of two shapes. Both are reported the same way — one row per repository —
 * and the renderer shows them as collapsible sections, the way VS Code lists
 * the folders of a multi-root workspace. Submodules are listed only for the
 * root repository: a nested checkout's own submodules would need a tree the
 * source-control view has no room for.
 */
async function collectRepos(base: string): Promise<ExplorerRepoEntry[]> {
  if (await isRepoRoot(base)) {
    const repos: ExplorerRepoEntry[] = [
      {
        id: "root",
        label: basename(base),
        path: base,
        relativePath: "",
        isRoot: true,
        isRepo: true,
        branch: await currentBranch(base),
        pending: await countPending(base),
        initialized: true,
      },
    ];

    let statusOut = "";
    try {
      statusOut = await git(base, ["submodule", "status", "--recursive"]);
    } catch {
      // No `.gitmodules`, or git older than the flag: a root-only list is right.
      // It is also the right answer when git's own shell helper is unusable —
      // observed on Windows when PATH has no Git\usr\bin, where `git submodule`
      // dies with "basename: command not found". A missing submodule row must
      // not take the repository list down with it.
      return repos;
    }

    const seen = new Set<string>();
    for (const module of parseSubmoduleStatus(statusOut)) {
      if (seen.has(module.path)) continue;
      seen.add(module.path);
      // A submodule path comes from git, but it is still a path: containment is
      // re-checked so a crafted `.gitmodules` cannot make us stat outside the
      // task directory.
      const inside = await resolveInside(base, module.path);
      if (typeof inside !== "string") continue;
      const initialized = module.state !== "uninitialized";
      repos.push({
        id: `sub:${module.path}`,
        label: basename(module.path),
        path: inside,
        relativePath: module.path,
        isRoot: false,
        isRepo: true,
        branch: initialized ? await currentBranch(inside) : null,
        pending: initialized ? await countPending(inside) : null,
        initialized,
      });
    }
    return repos;
  }

  const children = await checkoutChildren(base);
  if (children.length === 0) {
    // A task with no repository resource. It still has files worth listing, so
    // the row exists — with `isRepo: false`, which is what keeps it out of the
    // source-control view instead of showing it as a broken repository.
    return [
      {
        id: "root",
        label: basename(base),
        path: base,
        relativePath: "",
        isRoot: true,
        isRepo: false,
        branch: null,
        pending: null,
        initialized: true,
      },
    ];
  }

  const repos: ExplorerRepoEntry[] = [];
  for (const name of children) {
    const dir = join(base, name);
    repos.push({
      id: `dir:${name}`,
      label: name,
      path: dir,
      relativePath: name,
      isRoot: false,
      isRepo: true,
      branch: await currentBranch(dir),
      pending: await countPending(dir),
      initialized: true,
    });
  }
  return repos;
}

// --- file pairs -----------------------------------------------------------

type BlobSide =
  | { status: "text"; text: string; size: number }
  | { status: "problem"; problem: "too-large" | "binary"; size: number }
  | { status: "absent" };

/**
 * One side of a diff, read from a git object.
 *
 * `cat-file -s` runs first: `cat-file -p` on a 200 MB blob would be buffered in
 * full before any size check could reject it. A missing object is the ordinary
 * case for an added file, not an error.
 */
async function readBlobSide(root: string, rev: string, path: string): Promise<BlobSide> {
  const spec = `${rev}:${path}`;
  let size: number;
  try {
    size = Number((await git(root, ["cat-file", "-s", spec])).trim());
  } catch {
    return { status: "absent" };
  }
  if (!Number.isFinite(size)) return { status: "absent" };
  if (size > MAX_TEXT_BYTES) return { status: "problem", problem: "too-large", size };

  let buffer: Buffer;
  try {
    buffer = await gitBuffer(root, ["cat-file", "-p", spec]);
  } catch {
    return { status: "absent" };
  }
  if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { status: "problem", problem: "binary", size };
  }
  return { status: "text", text: buffer.toString("utf8"), size };
}

/** The working-tree half of a pair: same checks, straight off the disk. */
async function readDiskSide(absolutePath: string): Promise<BlobSide> {
  try {
    const info = await stat(absolutePath);
    if (!info.isFile()) return { status: "absent" };
    if (info.size > MAX_TEXT_BYTES) {
      return { status: "problem", problem: "too-large", size: info.size };
    }
    const buffer = await readFile(absolutePath);
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return { status: "problem", problem: "binary", size: info.size };
    }
    return { status: "text", text: buffer.toString("utf8"), size: info.size };
  } catch {
    return { status: "absent" };
  }
}

/**
 * Where a renamed file used to live.
 *
 * Without this a rename renders as "the whole file was added": the base side has
 * no blob under the new name, the left editor comes back empty, and the reader
 * concludes every line is new. The lookup deliberately does **not** pass `-- path`
 * — a pathspec disables rename detection in git, so the scan has to cover the
 * whole change set and match on the destination path.
 */
async function renameSource(root: string, rangeArgs: string[], path: string): Promise<string | null> {
  try {
    const out = await git(root, ["diff", "--name-status", "-M", "-z", ...rangeArgs]);
    const parts = out.split("\0");
    let index = 0;
    while (index < parts.length) {
      const status = parts[index];
      if (!status) break;
      if (status.startsWith("R") || status.startsWith("C")) {
        if (parts[index + 2] === path) return parts[index + 1] || null;
        index += 3;
      } else {
        index += 2;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function emptyPair(path: string): ExplorerFilePair {
  return {
    original: "",
    modified: "",
    originalPath: path,
    modifiedPath: path,
    originalSize: 0,
    modifiedSize: 0,
    problem: null,
  };
}

// --- handlers -------------------------------------------------------------

export function setupExplorerIpc(): void {
  ipcMain.handle(EXPLORER_ROOT_INFO_CHANNEL, async (event): Promise<ExplorerResult<ExplorerRootInfo>> => {
    const roots = await rootsForWindow(event);
    if (!roots) return failure("no-root");

    const [worktree, project] = await Promise.all([
      existingDirectory(roots.worktree),
      existingDirectory(roots.project),
    ]);
    if (!worktree && !project) return failure("not-a-directory");

    return ok<ExplorerRootInfo>({
      worktree,
      project,
      branch: roots.branch,
      label: basename(project ?? worktree ?? ""),
      defaultTarget: worktree ? "worktree" : "project",
      worktreeGone: !worktree && Boolean(roots.worktree),
    });
  });

  ipcMain.handle(
    EXPLORER_LIST_FILES_CHANNEL,
    async (
      event,
      target: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ files: string[]; truncated: boolean }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      try {
        // One call covers tracked and untracked files while honouring
        // .gitignore — cheaper and more faithful than a recursive readdir.
        const stdout = await git(resolved.root, [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ]);
        const files = stdout.split("\0").filter(Boolean).sort();
        const truncated = files.length > MAX_LISTED_FILES;
        return ok({ files: truncated ? files.slice(0, MAX_LISTED_FILES) : files, truncated });
      } catch (error) {
        // Not a repository (the ordinary shape of a task directory): fall back
        // to reading it, so a folder full of files is not reported as unreadable.
        if (!(error instanceof Error && error.message === "git_not_found")) {
          try {
            return ok(await listFilesFromDisk(resolved.root));
          } catch {
            // Fall through to the git failure below.
          }
        }
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_READ_FILE_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ content: ExplorerFileContent }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      try {
        const info = await stat(inside);
        if (!info.isFile()) return failure("not-found");
        if (info.size > MAX_TEXT_BYTES) {
          return ok<{ content: ExplorerFileContent }>({
            content: { kind: "too-large", size: info.size },
          });
        }

        const buffer = await readFile(inside);
        const head = buffer.subarray(0, BINARY_SNIFF_BYTES);
        if (head.includes(0)) {
          return ok<{ content: ExplorerFileContent }>({
            content: { kind: "binary", size: info.size },
          });
        }

        return ok<{ content: ExplorerFileContent }>({
          content: { kind: "text", text: buffer.toString("utf8"), size: info.size, truncated: false },
        });
      } catch {
        return failure("not-found");
      }
    },
  );

  ipcMain.handle(
    EXPLORER_READ_BYTES_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ file: ExplorerFileBytes }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      // The same containment check as `readFile`: the only paths a renderer can
      // ask for are ones that resolve inside the root it was opened on.
      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      try {
        const info = await stat(inside);
        if (!info.isFile()) return failure("not-found");
        if (info.size > MAX_BYTES_BYTES) return failure("too-large");

        const buffer = await readFile(inside);
        return ok<{ file: ExplorerFileBytes }>({
          file: {
            // A `Uint8Array` view, not the Buffer: Buffers serialise as a plain
            // object over IPC and arrive as `{type:"Buffer",data:[…]}`.
            bytes: new Uint8Array(buffer),
            mimeType: mimeTypeFor(inside),
            size: info.size,
          },
        });
      } catch {
        return failure("not-found");
      }
    },
  );

  ipcMain.handle(
    EXPLORER_GIT_STATUS_CHANNEL,
    async (
      event,
      target: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerChangeSet>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      try {
        if (target === "project") {
          if (!roots.branch) return ok<ExplorerChangeSet>({ entries: [], truncated: false, base: null, baseStrategy: "none" });
          return ok(await collectBranchChanges(resolved.root, roots.branch));
        }
        return ok(await collectWorktreeChanges(resolved.root));
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_FILE_PAIR_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerFilePair>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      if (typeof path !== "string" || path.length === 0) return failure("outside-root");

      // Deleted files have no realpath, so the lexical containment check is the
      // one that has to pass here (`resolveInside` still returns the resolved
      // path in that case).
      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      const requestedBase =
        options && typeof options === "object" && typeof (options as { base?: unknown }).base === "string"
          ? (options as { base: string }).base
          : null;
      // Which pair of documents the row that was clicked stands for. See
      // `ExplorerDiffSide`: the "Staged Changes" group is HEAD↔index, the
      // "Changes" group is HEAD↔disk.
      const requestedSide =
        options && typeof options === "object" && (options as { side?: unknown }).side === "index"
          ? "index"
          : "worktree";

      try {
        const isProject = target === "project";
        const base = isProject
          ? requestedBase ?? (await resolveBaseline(resolved.root, roots.branch ?? "")).base
          : "HEAD";
        if (!base) return ok(emptyPair(path));

        let original = await readBlobSide(resolved.root, base, path);
        let modified: BlobSide;
        if (isProject) {
          if (!roots.branch) return ok(emptyPair(path));
          modified = await readBlobSide(resolved.root, roots.branch, path);
        } else if (requestedSide === "index") {
          // An empty revision produces the `:<path>` spec, which is git's name
          // for "stage 0 of the index" — the staged content, no write involved.
          modified = await readBlobSide(resolved.root, "", path);
        } else {
          modified = await readDiskSide(inside);
        }
        let originalPath = path;

        if (original.status === "absent") {
          const rangeArgs = isProject ? [`${base}..${roots.branch}`] : ["HEAD"];
          const from = await renameSource(resolved.root, rangeArgs, path);
          if (from && from !== path) {
            const renamed = await readBlobSide(resolved.root, base, from);
            if (renamed.status !== "absent") {
              original = renamed;
              originalPath = from;
            }
          }
        }

        const problem =
          original.status === "problem"
            ? original.problem
            : modified.status === "problem"
              ? modified.problem
              : null;

        return ok<ExplorerFilePair>({
          original: original.status === "text" ? original.text : "",
          modified: modified.status === "text" ? modified.text : "",
          originalPath,
          modifiedPath: path,
          originalSize: original.status === "absent" ? 0 : original.size,
          modifiedSize: modified.status === "absent" ? 0 : modified.size,
          problem,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_FILE_PAIR_AT_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      rev: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerFilePair>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      if (typeof path !== "string" || path.length === 0) return failure("outside-root");
      // A revision is interpolated into a `cat-file` spec (`<rev>:<path>`) and a
      // `^` suffix, so anything but hex would be able to smuggle in another
      // object spec — `HEAD~10` is fine, `HEAD:../../x` is not.
      if (typeof rev !== "string" || !/^[0-9a-f]{4,64}$/i.test(rev)) {
        return failure("failed", "Invalid revision");
      }

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      try {
        // `<rev>^` is the first parent. A root commit has none, which reads as
        // "added" — the same shape an added file has in the working-tree diff.
        const [original, modified] = await Promise.all([
          readBlobSide(resolved.root, `${rev}^`, path),
          readBlobSide(resolved.root, rev, path),
        ]);
        const problem =
          original.status === "problem"
            ? original.problem
            : modified.status === "problem"
              ? modified.problem
              : null;

        return ok<ExplorerFilePair>({
          original: original.status === "text" ? original.text : "",
          modified: modified.status === "text" ? modified.text : "",
          originalPath: path,
          modifiedPath: path,
          originalSize: original.status === "absent" ? 0 : original.size,
          modifiedSize: modified.status === "absent" ? 0 : modified.size,
          problem,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_FILE_HISTORY_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ revisions: ExplorerCommit[]; truncated: boolean }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      if (typeof path !== "string" || path.length === 0) return failure("outside-root");

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      const requested =
        options && typeof options === "object" ? (options as { limit?: unknown }).limit : undefined;

      try {
        return ok(
          await collectFileHistory(resolved.root, path, clampLimit(requested, DEFAULT_HISTORY_LIMIT)),
        );
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_BLAME_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerBlame>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      if (typeof path !== "string" || path.length === 0) return failure("outside-root");

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      try {
        return ok(await collectBlame(resolved.root, path));
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_GIT_LOG_CHANNEL,
    async (
      event,
      target: unknown,
      options: unknown,
    ): Promise<
      ExplorerResult<{ commits: ExplorerCommit[]; branch: string | null; truncated: boolean }>
    > => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const requested =
        options && typeof options === "object" ? (options as { limit?: unknown }).limit : undefined;

      try {
        return ok(await collectLog(resolved.root, clampLimit(requested, DEFAULT_LOG_LIMIT)));
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_BRANCH_STATE_CHANNEL,
    async (
      event,
      target: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerBranchState>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const requested =
        options && typeof options === "object" ? (options as { limit?: unknown }).limit : undefined;

      try {
        return ok(await collectBranchState(resolved.root, clampLimit(requested, DEFAULT_LOG_LIMIT)));
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_COMMIT_FILES_CHANNEL,
    async (
      event,
      target: unknown,
      rev: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ files: ExplorerFileEntry[] }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      if (typeof rev !== "string" || !/^[0-9a-f]{4,64}$/i.test(rev)) {
        return failure("failed", "Invalid revision");
      }

      try {
        return ok({ files: await collectCommitFiles(resolved.root, rev) });
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_REPOS_CHANNEL,
    async (event, target: unknown): Promise<ExplorerResult<{ repos: ExplorerRepoEntry[] }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target);
      if ("ok" in resolved) return resolved;

      try {
        return ok({ repos: await collectRepos(resolved.root) });
      } catch (error) {
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      }
    },
  );

  ipcMain.handle(
    EXPLORER_SEARCH_CHANNEL,
    async (
      event,
      target: unknown,
      query: unknown,
      options: unknown,
    ): Promise<ExplorerResult<ExplorerSearchResult>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      if (typeof query !== "string" || query.trim().length === 0) return failure("invalid-query");

      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const settings = (options ?? {}) as Record<string, unknown>;
      const text = (key: string): string | undefined => {
        const value = settings[key];
        return typeof value === "string" && value.trim().length > 0 ? value : undefined;
      };
      const requestId = typeof settings.requestId === "string" ? settings.requestId : null;
      const files = Array.isArray(settings.files)
        ? settings.files.filter((item): item is string => typeof item === "string")
        : undefined;

      /**
       * The pattern is validated here, not by the engine.
       *
       * The Node walker happens to throw a `SyntaxError` from `new RegExp`, and
       * the handler turned that into `invalid-query`; ripgrep instead exits with
       * status 2 and prints to stderr, which is suppressed and unread — so with
       * ripgrep the same typo came back as "no results found". Checking once, up
       * front, keeps the answer identical whichever engine runs.
       */
      if (settings.regex === true) {
        try {
          new RegExp(query);
        } catch (error) {
          return failure("invalid-query", error instanceof Error ? error.message : undefined);
        }
      }

      const control: SearchControl = { cancelled: false, stop: null };
      const key = requestId ? searchKey(event, requestId) : null;
      if (key) searchControls.set(key, control);

      const started = Date.now();
      const sender = event.sender;
      const onProgress = (matchedFiles: number, matches: number, batch: ExplorerSearchFile[]): void => {
        if (!requestId || sender.isDestroyed()) return;
        const progress: ExplorerSearchProgress = {
          requestId,
          files: matchedFiles,
          matches,
          scanned: 0,
          elapsedMs: Date.now() - started,
          batch,
          done: false,
        };
        sender.send(EXPLORER_SEARCH_PROGRESS_CHANNEL, progress);
      };

      try {
        const result = await searchRepository(
          resolved.root,
          query,
          {
            matchCase: settings.matchCase === true,
            wholeWord: settings.wholeWord === true,
            regex: settings.regex === true,
            include: text("include"),
            exclude: text("exclude"),
            files,
          },
          control,
          onProgress,
        );

        // A closing tick, so the panel can stop the spinner without having to
        // treat the response as the only signal — and so a search that ended
        // before its first tick still reports a final state.
        if (requestId && !sender.isDestroyed()) {
          const total = result.files.reduce((sum, file) => sum + file.totalMatches, 0);
          sender.send(EXPLORER_SEARCH_PROGRESS_CHANNEL, {
            requestId,
            files: result.files.length,
            matches: total,
            scanned: result.scanned,
            elapsedMs: Date.now() - started,
            done: true,
          } satisfies ExplorerSearchProgress);
        }

        return ok(result);
      } catch (error) {
        // A bad pattern is the reader's typo, not a broken installation: it gets
        // its own reason so the panel can say "invalid regular expression"
        // instead of "failed to load".
        if (error instanceof SyntaxError) return failure("invalid-query", error.message);
        if (error instanceof Error && error.message === "git_not_found") return failure("no-git");
        return failure("failed", error instanceof Error ? error.message : undefined);
      } finally {
        if (key) searchControls.delete(key);
      }
    },
  );

  /**
   * Stop one running search.
   *
   * `cancelled: false` for an unknown id is the honest answer, not an error: the
   * search may have finished between the click and the message, and a toast
   * saying "that search no longer exists" for a completed search would be noise.
   */
  ipcMain.handle(
    EXPLORER_SEARCH_CANCEL_CHANNEL,
    async (event, requestId: unknown): Promise<ExplorerResult<{ cancelled: boolean }>> => {
      if (typeof requestId !== "string" || requestId.length === 0) return failure("invalid-query");
      const control = searchControls.get(searchKey(event, requestId));
      if (!control) return ok({ cancelled: false });
      control.cancelled = true;
      control.stop?.();
      return ok({ cancelled: true });
    },
  );

  /**
   * The absolute path behind a relative one.
   *
   * Exists so "copy path" can hand the reader something they can paste into a
   * terminal. No `stat`: a deleted file still has a path worth copying.
   */
  ipcMain.handle(
    EXPLORER_ABSOLUTE_PATH_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ absolutePath: string }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;
      return ok({ absolutePath: inside });
    },
  );

  /**
   * The one channel that takes an absolute path.
   *
   * Its callers are symbol jumps, so the path arrives from gopls rather than
   * from the renderer's own state — which is why it cannot be addressed against
   * a root the way everything else is. `readExternalFile` validates instead:
   * three whitelisted roots, lexical and realpath containment, and a source
   * extension allowlist. The window's roots still come from `rootsForWindow`,
   * so a window can never widen the set for itself.
   */
  ipcMain.handle(
    EXPLORER_READ_EXTERNAL_CHANNEL,
    async (event, path: unknown): Promise<ExplorerResult<{ file: ExplorerExternalFile }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const goRoots = await discoverGoRoots();
      return readExternalFile(path, [roots.worktree, roots.project], goRoots);
    },
  );

  /**
   * Where an absolute path belongs, without reading it.
   *
   * A symbol jump hands back an absolute path and nothing else; the tab that
   * should open is not the same kind for the three possible answers. Inside the
   * checkout it is an ordinary file tab — relative path, tree reveal, diff —
   * which is why `relative` is computed here rather than in the renderer: only
   * the main process knows which root the path is under.
   */
  ipcMain.handle(
    EXPLORER_CLASSIFY_CHANNEL,
    async (event, path: unknown): Promise<ExplorerResult<{ location: ExplorerLocation }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const goRoots = await discoverGoRoots();
      const home = await classifyExternal(path, [roots.worktree, roots.project], goRoots);
      if ("ok" in home) return home;
      return ok({
        location: {
          path: home.root,
          origin: home.origin,
          relative:
            relativeInside(roots.worktree, home.root) ?? relativeInside(roots.project, home.root),
        },
      });
    },
  );

  /**
   * Show one file in the OS file manager.
   *
   * Still read-only in the sense that matters — nothing in the task directory is
   * written; it only asks Explorer/Finder to select that entry. A path that is
   * gone (the removed side of a diff) opens its directory instead, because
   * `showItemInFolder` on a missing path does nothing at all and the command
   * would look broken.
   */
  ipcMain.handle(
    EXPLORER_SHOW_IN_FOLDER_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ absolutePath: string }>> => {
      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;

      const inside = await resolveInside(resolved.root, path);
      if (typeof inside !== "string") return inside;

      try {
        await stat(inside);
        shell.showItemInFolder(inside);
      } catch {
        const error = await shell.openPath(dirname(inside));
        if (error) return failure("not-found");
      }
      return ok({ absolutePath: inside });
    },
  );

  // --- write-shaped channels ---------------------------------------------
  //
  // Everything below changes something on disk. They share one shape: resolve
  // the window's root, clean the renderer's relative path, run `resolveInside`
  // (the containment guarantee), then hand the absolute path to
  // `explorer-write.ts`. None of them accepts an absolute path from the
  // renderer, so a renderer cannot reach a directory the window was not opened
  // on even though it runs with `webSecurity: false`.

  ipcMain.handle(
    EXPLORER_WRITE_FILE_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      content: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ bytes: number }>> => {
      if (typeof content !== "string") return failure("failed", "content must be a string");
      const addressed = await resolveWriteTarget(event, target, path, options);
      if ("ok" in addressed) return addressed;

      const written = await writeTextFile(addressed.absolutePath, content);
      if (!written.ok) return failure(written.reason, written.message);
      return ok({ bytes: written.bytes ?? 0 });
    },
  );

  ipcMain.handle(
    EXPLORER_CREATE_ENTRY_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ path: string }>> => {
      const kind = (options as { kind?: unknown } | null)?.kind;
      if (kind !== "file" && kind !== "directory") return failure("invalid-name", "unknown kind");
      const addressed = await resolveWriteTarget(event, target, path, options, { mustNotExist: true });
      if ("ok" in addressed) return addressed;

      const created = await createEntry(addressed.absolutePath, kind);
      if (!created.ok) return failure(created.reason, created.message);
      return ok({ path: addressed.relativePath });
    },
  );

  ipcMain.handle(
    EXPLORER_RENAME_ENTRY_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      nextPath: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ path: string }>> => {
      const from = await resolveWriteTarget(event, target, path, options);
      if ("ok" in from) return from;
      const to = await resolveWriteTarget(event, target, nextPath, options);
      if ("ok" in to) return to;

      const moved = await renameEntry(from.absolutePath, to.absolutePath);
      if (!moved.ok) return failure(moved.reason, moved.message);
      return ok({ path: to.relativePath });
    },
  );

  /**
   * Delete one entry, through the OS trash.
   *
   * `shell.trashItem` rather than `rm`: a mis-click in a file tree must be
   * recoverable from Explorer/Finder, the same way VS Code's delete is. When the
   * platform has no trash (a bare Linux session without a desktop) the entry is
   * removed outright and `trashed: false` says so, instead of pretending.
   */
  ipcMain.handle(
    EXPLORER_DELETE_ENTRY_CHANNEL,
    async (
      event,
      target: unknown,
      path: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ path: string; trashed: boolean }>> => {
      const addressed = await resolveWriteTarget(event, target, path, options);
      if ("ok" in addressed) return addressed;
      // The root itself is not deletable: the window was opened on it.
      if (addressed.relativePath.length === 0) return failure("outside-root");

      try {
        await shell.trashItem(addressed.absolutePath);
        return ok({ path: addressed.relativePath, trashed: true });
      } catch {
        try {
          const info = await stat(addressed.absolutePath);
          if (info.isDirectory()) {
            await rm(addressed.absolutePath, { recursive: true, force: false });
          } else {
            await unlink(addressed.absolutePath);
          }
          return ok({ path: addressed.relativePath, trashed: false });
        } catch (error) {
          if ((error as { code?: string }).code === "ENOENT") return failure("not-found");
          return failure("failed", error instanceof Error ? error.message : String(error));
        }
      }
    },
  );

  ipcMain.handle(
    EXPLORER_STAGE_CHANNEL,
    async (
      event,
      target: unknown,
      paths: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ paths: string[] }>> => {
      const addressed = await resolveWriteBatch(event, target, paths, options);
      if ("ok" in addressed) return addressed;
      try {
        await git(addressed.root, ["add", "--", ...addressed.relativePaths]);
        return ok({ paths: addressed.relativePaths });
      } catch (error) {
        return failure("failed", error instanceof Error ? error.message : String(error));
      }
    },
  );

  /**
   * Unstage without touching the working tree.
   *
   * `git restore --staged` needs a HEAD to restore from; a repository whose
   * first commit has not happened yet has none, and there the only honest
   * equivalent is `rm --cached`, which unstages without changing the files.
   */
  ipcMain.handle(
    EXPLORER_UNSTAGE_CHANNEL,
    async (
      event,
      target: unknown,
      paths: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ paths: string[] }>> => {
      const addressed = await resolveWriteBatch(event, target, paths, options);
      if ("ok" in addressed) return addressed;
      const hasHead = (await headCommit(addressed.root)) !== null;
      try {
        if (hasHead) {
          await git(addressed.root, ["restore", "--staged", "--", ...addressed.relativePaths]);
        } else {
          await git(addressed.root, ["rm", "--cached", "--quiet", "--", ...addressed.relativePaths]);
        }
        return ok({ paths: addressed.relativePaths });
      } catch (error) {
        return failure("failed", error instanceof Error ? error.message : String(error));
      }
    },
  );

  /**
   * Commit what is already staged.
   *
   * No `git add` anywhere: "commit" means the index, and quietly sweeping the
   * rest of the working tree in would make the change list — which is the whole
   * point of this panel — disagree with the commit it produced.
   */
  ipcMain.handle(
    EXPLORER_COMMIT_CHANNEL,
    async (
      event,
      target: unknown,
      message: unknown,
      options: unknown,
    ): Promise<ExplorerResult<{ hash: string; summary: string }>> => {
      if (typeof message !== "string") return failure("failed", "message must be a string");
      const trimmed = message.trim();
      if (trimmed.length === 0) return failure("failed", "empty-message");
      if (trimmed.length > MAX_COMMIT_MESSAGE) return failure("failed", "message-too-long");

      const roots = await rootsForWindow(event);
      if (!roots) return failure("no-root");
      const resolved = await rootForTarget(roots, target, repoIdOf(options));
      if ("ok" in resolved) return resolved;
      const { root } = resolved;

      const staged = await stagedPaths(root);
      if (staged.length === 0) return failure("nothing-staged");

      try {
        await git(root, ["commit", "-m", trimmed]);
        const hash = (await git(root, ["rev-parse", "HEAD"])).trim();
        return ok({ hash, summary: trimmed.split("\n")[0] ?? trimmed });
      } catch (error) {
        return failure("failed", error instanceof Error ? error.message : String(error));
      }
    },
  );
}

const MAX_COMMIT_MESSAGE = 8_000;

/** The paths the index holds, in git's forward-slash form. */
async function stagedPaths(root: string): Promise<string[]> {
  const output = await git(root, ["diff", "--cached", "--name-only", "-z"]);
  return output.split("\0").filter((entry) => entry.length > 0);
}

/**
 * Resolve one write target, cleaning the renderer's path first.
 *
 * Two checks, in this order and for different reasons: `normaliseNewPath`
 * rejects a name the filesystem would silently rewrite (`a.`, `CON`), and
 * `resolveInside` is the actual containment boundary. A path that is clean but
 * climbs out is refused by the second.
 */
async function resolveWriteTarget(
  event: IpcMainInvokeEvent,
  target: unknown,
  path: unknown,
  options: unknown,
  { mustNotExist = false }: { mustNotExist?: boolean } = {},
): Promise<{ root: string; relativePath: string; absolutePath: string } | ExplorerFailure> {
  const cleaned = normaliseNewPath(path);
  if (cleaned === null) return failure("invalid-name");

  const roots = await rootsForWindow(event);
  if (!roots) return failure("no-root");
  const resolved = await rootForTarget(roots, target, repoIdOf(options));
  if ("ok" in resolved) return resolved;

  const inside = await resolveInside(resolved.root, cleaned);
  if (typeof inside !== "string") return inside;

  if (mustNotExist) {
    try {
      await stat(inside);
      return failure("exists");
    } catch {
      // Free to use.
    }
  }
  return { root: resolved.root, relativePath: cleaned, absolutePath: inside };
}

/** The same for a batch of paths that a git command will act on. */
async function resolveWriteBatch(
  event: IpcMainInvokeEvent,
  target: unknown,
  paths: unknown,
  options: unknown,
): Promise<{ root: string; relativePaths: string[] } | ExplorerFailure> {
  if (!Array.isArray(paths) || paths.length === 0) return failure("failed", "empty-selection");
  if (paths.length > MAX_BATCH_PATHS) return failure("failed", "too-many-paths");

  const roots = await rootsForWindow(event);
  if (!roots) return failure("no-root");
  const resolved = await rootForTarget(roots, target, repoIdOf(options));
  if ("ok" in resolved) return resolved;

  const relativePaths: string[] = [];
  for (const path of paths) {
    const cleaned = normaliseNewPath(path);
    if (cleaned === null) return failure("invalid-name");
    const inside = await resolveInside(resolved.root, cleaned);
    if (typeof inside !== "string") return inside;
    relativePaths.push(cleaned);
  }
  return { root: resolved.root, relativePaths };
}

const MAX_BATCH_PATHS = 500;

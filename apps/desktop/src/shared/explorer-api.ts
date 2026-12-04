/**
 * Wire contract between the explorer window's renderer and the main process.
 *
 * Every request carries a `target`, never an absolute path: the main process
 * resolves the target against the root it recorded for *this* window when the
 * window was created (see `main/explorer-ipc.ts`). A renderer therefore cannot
 * ask for a directory it was not opened on, and `..` is rejected after
 * `path.resolve` normalisation.
 */

export const EXPLORER_OPEN_CHANNEL = "window:open-explorer";
export const EXPLORER_ROOT_INFO_CHANNEL = "explorer:root-info";
export const EXPLORER_LIST_FILES_CHANNEL = "explorer:list-files";
export const EXPLORER_READ_FILE_CHANNEL = "explorer:read-file";
export const EXPLORER_READ_BYTES_CHANNEL = "explorer:read-bytes";
export const EXPLORER_GIT_STATUS_CHANNEL = "explorer:git-status";
export const EXPLORER_FILE_PAIR_CHANNEL = "explorer:file-pair";
export const EXPLORER_FILE_PAIR_AT_CHANNEL = "explorer:file-pair-at";
export const EXPLORER_FILE_HISTORY_CHANNEL = "explorer:file-history";
export const EXPLORER_GIT_LOG_CHANNEL = "explorer:git-log";
/**
 * The three-way split of a branch's commits: nothing unpushed, unpushed, and
 * the part of the branch that is already on the remote.
 *
 * `gitLog` answers "what happened recently" but cannot say whether a commit
 * left the machine, and that is the question the source-control view was
 * missing an answer to.
 */
export const EXPLORER_BRANCH_STATE_CHANNEL = "explorer:branch-state";
export const EXPLORER_COMMIT_FILES_CHANNEL = "explorer:commit-files";
/**
 * Which commit last touched each line of one file (`git blame`).
 *
 * Read-only and per file, because that is how the inline annotation is shown:
 * an editor asks for the document it just opened, not for a repository-wide
 * index. Answering costs one git process, so the renderer only asks when the
 * reader has switched the annotation on.
 */
export const EXPLORER_BLAME_CHANNEL = "explorer:blame";
export const EXPLORER_REPOS_CHANNEL = "explorer:repos";
export const EXPLORER_SEARCH_CHANNEL = "explorer:search";
/**
 * Live progress for one running search, and the switch that stops it.
 *
 * A search over a large checkout used to be one blocking call with no evidence
 * that anything was happening and no way out of it. Progress is pushed on its
 * own channel keyed by `requestId` — several repositories are searched at once
 * in a multi-repo task, so a bare channel would mix four streams together — and
 * cancelling is a separate invoke so the panel can stop one of them without
 * disturbing the others.
 */
export const EXPLORER_SEARCH_PROGRESS_CHANNEL = "explorer:search-progress";
export const EXPLORER_SEARCH_CANCEL_CHANNEL = "explorer:search-cancel";
/**
 * Absolute on-disk path of one file, and its reveal in the OS file manager.
 *
 * Both exist for the tab context menu: "copy path" needs the absolute form,
 * which only the main process knows, and "show in File Explorer" has to happen
 * there. They take the same `target` + `path` + `repoId` addressing as every
 * other channel, so neither accepts an absolute path from the renderer.
 */
export const EXPLORER_ABSOLUTE_PATH_CHANNEL = "explorer:absolute-path";
export const EXPLORER_SHOW_IN_FOLDER_CHANNEL = "explorer:show-in-folder";
export const EXPLORER_CLASSIFY_CHANNEL = "explorer:classify";
export const EXPLORER_WRITE_FILE_CHANNEL = "explorer:write-file";
export const EXPLORER_CREATE_ENTRY_CHANNEL = "explorer:create-entry";
export const EXPLORER_RENAME_ENTRY_CHANNEL = "explorer:rename-entry";
export const EXPLORER_DELETE_ENTRY_CHANNEL = "explorer:delete-entry";
export const EXPLORER_STAGE_CHANNEL = "explorer:stage";
export const EXPLORER_UNSTAGE_CHANNEL = "explorer:unstage";
export const EXPLORER_COMMIT_CHANNEL = "explorer:commit";
/**
 * The one channel that takes an absolute path, and the only one that can read
 * outside the task directory.
 *
 * A symbol jump has to be able to land in the standard library or a module,
 * which live at absolute paths gopls knows and the window does not. Rather than
 * loosen `resolveInside` — whose whole value is that a relative path can never
 * escape — the outside world gets its own door: three whitelisted roots
 * (the checkout, `$GOROOT`, `$GOMODCACHE`), a source-extension allowlist, and a
 * label on the tab saying where the file came from.
 */
export const EXPLORER_READ_EXTERNAL_CHANNEL = "explorer:read-external";

/** Which root a request is addressed to. */
export type ExplorerTarget = "worktree" | "project";

/**
 * Which repository inside that root a request is addressed to.
 *
 * A task directory is not necessarily a repository: the daemon checks the
 * repository out one level down (`workdir/<repo>`), so a task with a repository
 * resource has a plain directory whose child *is* the git checkout. The window
 * therefore lists every repository it finds (see `ExplorerRepoEntry.id`) and
 * every request names the one it means.
 *
 * Omitted or `null` means the target root itself, which is what a task with no
 * repository — or with the checkout at the root — uses.
 */
export type ExplorerRepoOptions = { repoId?: string | null };

export type ExplorerFailureReason =
  | "no-root"
  | "no-git"
  | "outside-root"
  | "not-found"
  | "not-a-directory"
  /**
   * Write-shaped channels only: the target of a create/rename already exists.
   * Reported separately from `failed` so the renderer can say "a file with that
   * name is already there" instead of "the operation failed".
   */
  | "exists"
  /**
   * Write-shaped channels only: the renderer proposed a name this feature
   * refuses to create — a separator, `..`, a NUL, a Windows device name, or a
   * trailing dot/space Windows would silently strip.
   */
  | "invalid-name"
  /**
   * `commit` only: nothing is staged, so there is nothing to commit. VS Code
   * writes the message to the input box and stops; inventing an empty commit
   * would be worse than saying so.
   */
  | "nothing-staged"
  /** `readFileBytes` only: the file is beyond the single-message size ceiling. */
  | "too-large"
  /** `search` only: the request could not be turned into a matcher. */
  | "invalid-query"
  /**
   * `readExternal` only: the path is inside a whitelisted root but is not a
   * kind the channel serves — an executable under `$GOROOT/bin`, a binary in
   * the module cache. The roots are directories full of things a reader never
   * means, so the extension allowlist is part of the guard, not a nicety.
   */
  | "denied"
  | "failed";

export type ExplorerFailure = { ok: false; reason: ExplorerFailureReason; message?: string };
export type ExplorerResult<T> = ({ ok: true } & T) | ExplorerFailure;

export type ExplorerRootInfo = {
  /** Where the window was opened. Null when that root no longer exists. */
  worktree: string | null;
  project: string | null;
  /** Branch the task produced, when the server reported one. */
  branch: string | null;
  /** Display-only short name for the window subtitle. */
  label: string;
  /**
   * Which target the renderer should open with: a live worktree wins, a
   * finished task falls back to the durable project directory.
   */
  defaultTarget: ExplorerTarget;
  /** True when a worktree was expected but is gone (task finalised). */
  worktreeGone: boolean;
};

export type ExplorerFileEntry = {
  /** POSIX-style path relative to the target root. */
  path: string;
  /** Lines added, from `git diff --numstat`; null when unavailable. */
  additions: number | null;
  deletions: number | null;
  /** Porcelain status letters, e.g. "M", "A", "D", "??", "R". */
  status: string | null;
  untracked?: boolean;
  /**
   * The two columns of `git status --porcelain`: X compares the index to HEAD,
   * Y compares the worktree to the index. They are what lets the source-control
   * view split "Staged Changes" from "Changes" the way VS Code does; a file
   * with edits in both places appears in both groups.
   *
   * `null` when the entry does not come from a working-tree status (a branch
   * diff, or a commit's file list), where the split is meaningless.
   */
  indexStatus?: string | null;
  worktreeStatus?: string | null;
};

export type ExplorerChangeSet = {
  entries: ExplorerFileEntry[];
  /** True when the list was capped. */
  truncated: boolean;
  /** Base commit the diff is measured against, when known. */
  base: string | null;
  baseStrategy: "head" | "baseline" | "merge-base" | "none";
};

export type ExplorerFileContent =
  | { kind: "text"; text: string; size: number; truncated: boolean }
  | { kind: "binary"; size: number }
  | { kind: "too-large"; size: number };

/**
 * A file's raw bytes, for the kinds that are not read as text: images, PDFs,
 * audio and video.
 *
 * The bytes cross IPC instead of the renderer being handed a `file://` URL, so
 * the main process keeps the same containment guarantee it has for `readFile`:
 * the request is addressed to a target root, `..` and outside paths are
 * rejected, and a window can only reach the directories it was opened on.
 *
 * `mimeType` is derived from the extension, never sniffed — a mismatch only
 * affects which decoder the browser picks, and the file itself is never
 * rendered as markup (PDFs go to Chromium's plugin, media to the native
 * elements, images to `<img>`).
 */
export type ExplorerFileBytes = {
  /** Raw contents. Rendered as a `Blob` on the renderer side. */
  bytes: Uint8Array;
  /** `image/png`, `application/pdf`, `video/mp4`, … from the extension. */
  mimeType: string;
  size: number;
};

/**
 * Which two documents a working-tree diff compares.
 *
 * The source-control view shows two groups for the same file when it has edits
 * on both sides of the index (porcelain `MM`), and they are not the same diff:
 * `worktree` is HEAD↔disk, `index` is HEAD↔staged. Without this the "Staged
 * Changes" row rendered the same patch as "Changes", so a staged file looked
 * 100 % uncommitted and the staged half was unreachable.
 */
export type ExplorerDiffSide = "worktree" | "index";

/**
 * Both documents of one changed file.
 *
 * A unified patch cannot express the two things a real diff editor needs: where
 * the unchanged regions are and how long they are (git collapses them to three
 * context lines), and what the rest of the file says (so full-text search
 * inside the diff has nothing to match against). Monaco's diff editor works on
 * two documents, so this is the shape it is handed.
 */
export type ExplorerFilePair = {
  /** Base-side text. Empty when the file did not exist on that side. */
  original: string;
  /** Working-side text. Empty when the file was deleted. */
  modified: string;
  /**
   * Names to hand to the editor for language detection. They differ after a
   * rename, and using the old name on the left keeps syntax highlighting on
   * both sides.
   */
  originalPath: string;
  modifiedPath: string;
  originalSize: number;
  modifiedSize: number;
  /**
   * Set when a side could not be read as text. The renderer must degrade to a
   * message rather than show an empty editor, which would read as "no changes".
   */
  problem: null | "too-large" | "binary";
};

export type ExplorerApi = {
  rootInfo: () => Promise<ExplorerResult<ExplorerRootInfo>>;
  listFiles: (
    target: ExplorerTarget,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ files: string[]; truncated: boolean }>>;
  readFile: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ content: ExplorerFileContent }>>;
  /**
   * Read one file by absolute path, from one of three whitelisted roots: the
   * checkout this window was opened on, `$GOROOT` (standard library) or
   * `$GOMODCACHE` (dependencies).
   *
   * Every other channel takes a path *relative* to the window's root. This one
   * has to take an absolute path because its callers are symbol jumps: gopls
   * answers with a location, and there is no relative form of
   * `…/go/src/fmt/print.go` relative to a task directory. The main process
   * therefore validates the opposite way — the path is accepted only when it
   * resolves inside one of the three roots, checked lexically and again after
   * `realpath`, with a source-extension allowlist on top.
   */
  readExternal: (path: string) => Promise<ExplorerResult<{ file: ExplorerExternalFile }>>;
  /**
   * Raw bytes of one file, for the media kinds. Separate from `readFile`
   * because the text path deliberately refuses binaries and anything over 2 MB,
   * while a previewable image or PDF is exactly that.
   */
  readFileBytes: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ file: ExplorerFileBytes }>>;
  gitStatus: (
    target: ExplorerTarget,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<ExplorerChangeSet>>;
  filePair: (
    target: ExplorerTarget,
    path: string,
    options?: { base?: string | null; side?: ExplorerDiffSide } & ExplorerRepoOptions,
  ) => Promise<ExplorerResult<ExplorerFilePair>>;
  /** The same file at one commit against its direct parent. */
  filePairAt: (
    target: ExplorerTarget,
    path: string,
    rev: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<ExplorerFilePair>>;
  /** Commit history for one file, newest first (`git log --follow`). */
  fileHistory: (
    target: ExplorerTarget,
    path: string,
    options?: { limit?: number } & ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ revisions: ExplorerCommit[]; truncated: boolean }>>;
  /** Recent commits of the repository, for the source-control graph. */
  gitLog: (
    target: ExplorerTarget,
    options?: { limit?: number } & ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ commits: ExplorerCommit[]; branch: string | null; truncated: boolean }>>;
  /**
   * Where the branch stands against its upstream, and the two commit ranges
   * that make "unpushed" and "already pushed" visible.
   */
  branchState: (
    target: ExplorerTarget,
    options?: { limit?: number } & ExplorerRepoOptions,
  ) => Promise<ExplorerResult<ExplorerBranchState>>;
  /** Files a single commit touched, with line counts. */
  commitFiles: (
    target: ExplorerTarget,
    rev: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ files: ExplorerFileEntry[] }>>;
  /**
   * Which commit last touched each line of one file.
   *
   * Separate from `fileHistory`, which answers "which commits touched this
   * file" — blame answers "which commit is responsible for *this line*", and
   * that is what the inline annotation shows.
   */
  blame: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<ExplorerBlame>>;
  /**
   * Every repository the target directory holds: the directory itself when it
   * is one, otherwise the repositories found directly under it.
   */
  repos: (target: ExplorerTarget) => Promise<ExplorerResult<{ repos: ExplorerRepoEntry[] }>>;
  /**
   * Full-text search across one repository (or the target root).
   *
   * Read-only: results are positions, never edits. Replacing on disk is a
   * separate decision with its own confirmation flow, so it is deliberately not
   * part of this channel.
   */
  search: (
    target: ExplorerTarget,
    query: string,
    options?: ExplorerSearchOptions,
  ) => Promise<ExplorerResult<ExplorerSearchResult>>;
  /**
   * Subscribe to live progress for running searches. Returns the unsubscribe.
   *
   * One listener serves every concurrent search; the ticks carry their own
   * `requestId`, so the panel can ignore the repositories it did not ask for.
   */
  onSearchProgress: (listener: (progress: ExplorerSearchProgress) => void) => () => void;
  /**
   * Stop one running search and keep whatever it already found.
   *
   * Keyed by `requestId` rather than by repository: a multi-repo task has
   * several searches in flight and "cancel" in the UI means the one the reader
   * is watching.
   */
  cancelSearch: (requestId: string) => Promise<ExplorerResult<{ cancelled: boolean }>>;
  /** Absolute on-disk path of one file, for the copy-path commands. */
  absolutePath: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ absolutePath: string }>>;
  /**
   * Reveal one file in the OS file manager (Explorer / Finder), selecting it.
   *
   * A path that no longer exists — the left side of a diff for a deleted file —
   * opens its directory instead, so the command still lands somewhere sensible.
   */
  showInFolder: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ absolutePath: string }>>;
  /**
   * Decide where an absolute path belongs — the task's own tree, the standard
   * library, or a module — without reading it.
   *
   * A symbol jump answers with an absolute path and nothing else, and the tab
   * it should open is not the same kind in the three cases: inside the checkout
   * it is an ordinary file tab (relative path, tree reveal, diff all work),
   * outside it is an `external` tab with a badge and no write-shaped commands.
   */
  classify: (absolutePath: string) => Promise<ExplorerResult<{ location: ExplorerLocation }>>;
  /**
   * Replace one file's whole text.
   *
   * The only write-shaped primitive: rename-symbol, replace-in-files and "apply
   * this code action" all end up here, so there is one place that enforces the
   * containment check, the size ceiling and the "don't mangle the newline
   * style" rule.
   */
  writeFile: (
    target: ExplorerTarget,
    path: string,
    content: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ bytes: number }>>;
  /**
   * Create one file or directory. Fails with `exists` rather than overwriting:
   * the caller typed a name, it did not ask to clobber anything.
   */
  createEntry: (
    target: ExplorerTarget,
    path: string,
    options: ExplorerRepoOptions & { kind: "file" | "directory" },
  ) => Promise<ExplorerResult<{ path: string }>>;
  /**
   * Rename or move one entry. Used for both `F2` and drag-and-drop, because on
   * this side of the boundary they are the same operation: a rename inside one
   * directory and a move across two differ only in which side of `nextPath`
   * changes.
   */
  renameEntry: (
    target: ExplorerTarget,
    path: string,
    nextPath: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ path: string }>>;
  /**
   * Delete one entry, through the OS trash when there is one.
   *
   * `trashed: false` means the platform had no trash and the entry was removed
   * outright — reported rather than hidden, because "I can get it back" is the
   * difference between a slip and a loss.
   */
  deleteEntry: (
    target: ExplorerTarget,
    path: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ path: string; trashed: boolean }>>;
  /** Add paths to the index (`git add --`). Returns what actually went in. */
  stage: (
    target: ExplorerTarget,
    paths: string[],
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ paths: string[] }>>;
  /** Remove paths from the index without touching the working tree. */
  unstage: (
    target: ExplorerTarget,
    paths: string[],
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ paths: string[] }>>;
  /**
   * Commit what is staged. Deliberately does not add anything first: "commit"
   * in VS Code means the index, and silently staging the rest would make the
   * change list a liar.
   */
  commit: (
    target: ExplorerTarget,
    message: string,
    options?: ExplorerRepoOptions,
  ) => Promise<ExplorerResult<{ hash: string; summary: string }>>;
};

/**
 * Where an absolute path lives, as the classifier sees it.
 *
 * `relative` is present only for `origin: "worktree"` — it is what makes the
 * jump land in an ordinary tab instead of an external one. `null` means "not
 * relative to the window's roots", which for a worktree path can only happen
 * when it belongs to the other target (project vs worktree).
 */
export type ExplorerLocation = {
  /** Absolute, symlink-resolved. */
  path: string;
  origin: ExplorerExternalOrigin;
  relative: string | null;
};

/**
 * One commit, reduced to what the timeline and the graph actually render.
 *
 * `refs` and `parents` exist so the renderer can badge `main` / `origin/main`
 * and mark merges without a second round trip; the graph is drawn from the
 * parent links rather than from `git log --graph`'s ASCII art, which cannot be
 * styled.
 */
export type ExplorerCommit = {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  /** Author date, ISO 8601. */
  date: string;
  refs: string[];
  parents: string[];
};

/**
 * One line's last commit, as `git blame --line-porcelain` reports it.
 *
 * `date` is empty rather than invented when git did not report an author time —
 * a boundary record still has a summary and an author, and dropping the whole
 * line for a missing timestamp would leave a gap in the annotation.
 */
export type ExplorerBlameLine = {
  /** 1-based, in the file as it is on disk now. */
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  /** Author date, ISO 8601; empty when git did not report one. */
  date: string;
  summary: string;
};

/**
 * A file's blame, capped.
 *
 * `truncated` means the ceiling was hit, not that the file is short: the
 * annotation then covers the first `BLAME_MAX_LINES` lines and the toolbar can
 * say so instead of silently annotating half a file.
 */
export type ExplorerBlame = {
  lines: ExplorerBlameLine[];
  truncated: boolean;
};

/**
 * A branch's position relative to the commit it tracks, plus the two commit
 * ranges the source-control view renders as its own sections.
 *
 * The third range is the one that was missing: `base..@{upstream}` lists the
 * commits that already reached the remote but exist only on this branch. They
 * disappear once the branch is merged into the default branch, which is exactly
 * what "本分支专有" means — there is nothing to filter out by hand.
 *
 * `base` is the fork point with the *default* branch (`origin/HEAD`), not with
 * the upstream. The difference matters: with everything pushed, HEAD and the
 * upstream are the same commit, their merge-base is HEAD, and a
 * `merge-base..@{upstream}` range is empty — the section would blank out the
 * moment the reader finished pushing.
 *
 * Every field degrades to something honest rather than to an error: no
 * upstream → `upstream: null` and `pushedOnBranch: []`; detached HEAD →
 * `branch: null` and no ranges at all; a repository without a remote → an empty
 * `base` and the whole history as unpushed.
 */
export type ExplorerBranchState = {
  branch: string | null;
  /** Tracking ref as git names it, e.g. `origin/ework-112`. */
  upstream: string | null;
  /** Commits on HEAD that the upstream does not have yet. */
  ahead: number;
  /** Commits on the upstream that HEAD does not have yet. */
  behind: number;
  /** Fork point of HEAD and the default branch; where this branch's work starts. */
  base: string | null;
  /** `@{upstream}..HEAD`, newest first. */
  unpushed: ExplorerCommit[];
  /** `base..@{upstream}`, newest first — pushed, yet still branch-only. */
  pushedOnBranch: ExplorerCommit[];
  /** True when either list hit the requested ceiling. */
  truncated: boolean;
};

/** A repository the SCM view can talk about. */
export type ExplorerRepoEntry = {
  /**
   * `root` for the target directory itself, `dir:<name>` for a checkout found
   * one level down (the daemon's layout: `workdir/<repo>`), `sub:<path>` for a
   * submodule of the root repository. Never a path — the main process maps it
   * back to a directory it already knows.
   */
  id: string;
  label: string;
  /** Absolute path, display only — never round-tripped back into a request. */
  path: string;
  /** Path relative to the target root, POSIX separators; empty for `root`. */
  relativePath: string;
  isRoot: boolean;
  /**
   * False for a plain directory that holds no repository at all. Its files are
   * still listed (the explorer falls back to reading the directory), but it has
   * no branch, no changes and no history, so the SCM view leaves it out.
   */
  isRepo: boolean;
  branch: string | null;
  /** Uncommitted entries; `null` when git could not be read. */
  pending: number | null;
  /** Submodules that have not been checked out yet report false. */
  initialized: boolean;
};

/**
 * Search switches, mirroring VS Code's search view one for one: `matchCase`
 * (Aa), `wholeWord` (ab), `regex` (.*) and the two glob boxes.
 *
 * `include` / `exclude` are comma-separated glob lists as the reader types them
 * in VS Code's "files to include"/"files to exclude" inputs (`src/**\/*.ts,
 * !**\/*.test.ts`). They are applied to repository-relative POSIX paths.
 */
export type ExplorerSearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  include?: string;
  exclude?: string;
  /**
   * Restrict the search to exactly these repository-relative paths, which is
   * what the sidebar's "仅选中项" switch means. Ignored when empty — an empty
   * selection must not turn into "search nothing".
   */
  files?: string[];
  /**
   * Correlates progress events and the cancel call with this one request.
   * Opaque to the main process; the renderer mints it.
   */
  requestId?: string;
} & ExplorerRepoOptions;

/**
 * One progress tick for a running search.
 *
 * `scanned` is 0 until the search finishes: ripgrep reports the number of files
 * it searched only in its closing summary — files it skipped produce no event
 * at all — so inventing a live count would mean inventing a number. What *is*
 * known live is how many files matched and how many matches were found, and
 * those are what the panel shows while the search runs.
 */
export type ExplorerSearchProgress = {
  requestId: string;
  /** Files that produced at least one match so far. */
  files: number;
  /** Matches found so far. */
  matches: number;
  /** Files actually searched; 0 while running, exact once `done`. */
  scanned: number;
  /** Milliseconds since the search started. */
  elapsedMs: number;
  /**
   * Files finished since the previous tick, in the same shape the response
   * uses, so the panel can render them before the search ends.
   *
   * Only ripgrep produces batches — the Node walker reports at the end — and a
   * file appears in exactly one batch, so appending is enough. The response
   * that follows is authoritative and replaces whatever was streamed.
   */
  batch?: ExplorerSearchFile[];
  /** True once no further progress will arrive. */
  done: boolean;
};

/** One occurrence inside a line. Columns are 1-based, in UTF-16 units. */
export type ExplorerSearchMatch = {
  line: number;
  column: number;
  /** Match length, for highlighting the hit inside `preview`. */
  length: number;
  /** The whole line, trimmed only at its ends. */
  preview: string;
  /**
   * The matched text itself.
   *
   * Replace needs it: before overwriting a file the caller re-reads the file and
   * checks that the text at `column` still *is* this string. Without that check
   * a result list a few seconds old would quietly replace the wrong span.
   */
  text?: string;
};

export type ExplorerSearchFile = {
  path: string;
  /** Matches kept for this file; capped by the per-file ceiling. */
  matches: ExplorerSearchMatch[];
  /** Every match found in the file, even when `matches` was capped. */
  totalMatches: number;
};

export type ExplorerSearchResult = {
  files: ExplorerSearchFile[];
  /** Files whose contents were actually read. */
  scanned: number;
  /**
   * Which backend ran. `ripgrep` is the fast path; `node` is the built-in walk
   * used when no `rg` binary is resolvable. Reported rather than inferred so a
   * "why is search slow here" question has an answer without a log file.
   */
  engine: "ripgrep" | "node";
  /** True when the reader stopped the search before it finished. */
  cancelled: boolean;
  /**
   * What stopped the walk early, when something did. `null` means the whole
   * repository was searched and the counts are complete.
   */
  limitHit: "files" | "matches" | "file-size" | null;
  /** True when the result was cut short at all (any of the three ceilings). */
  truncated: boolean;
};

/**
 * Which whitelisted root an external file came from.
 *
 * `worktree` is the checkout or project directory the window was opened on —
 * a definition can point anywhere inside it, including a repository the sidebar
 * lists one level down. `stdlib` is `$GOROOT`, `module` is `$GOMODCACHE`.
 */
export type ExplorerExternalOrigin = "worktree" | "stdlib" | "module";

/** One file read through the external channel, with its provenance. */
export type ExplorerExternalFile = {
  /** Absolute path, resolved on disk. Re-addressable: this channel takes it back. */
  path: string;
  /**
   * Where the file came from. The tab annotates `stdlib` as `[标准库]` and
   * `module` as `[依赖]` (the wording lives in the renderer's dictionary, not
   * here), so a reader knows the file is not part of the task and cannot be
   * diffed, revealed in the task's tree, or shown in the file manager.
   */
  origin: ExplorerExternalOrigin;
  content: ExplorerFileContent;
};

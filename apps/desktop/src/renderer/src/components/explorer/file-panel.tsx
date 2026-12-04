import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  ListChevronsDownUp,
  ListChevronsUpDown,
} from "@multica/ui/icons";
import type {
  ExplorerRepoEntry,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import { FileTree, parentDirectories, type FileOpenOptions, type FileTreeActions } from "./file-tree";
import {
  nextFileSortMode,
  readFileSortMode,
  writeFileSortMode,
  type FileSortMode,
} from "./file-sort";
import { FilterInput } from "./filter-input";
import { isConflictStatus, type FileStatusDecoration } from "./status-badge";import type { ExplorerStrings } from "./strings";

/**
 * The Files view, one section per repository.
 *
 * A task directory is not necessarily a repository: the daemon checks the
 * repository out at `workdir/<repo>` and leaves `workdir` itself a plain folder.
 * Both shapes are drawn the same way — a collapsible section per repository,
 * like the folders of a VS Code multi-root workspace — and a directory with no
 * repository at all still gets one section, because it still has files.
 *
 * The filter and the two collapse buttons are panel-level: they apply to every
 * section at once, which is what a reader with two checkouts open expects from
 * one search box.
 */

/** Expand-all / collapse-all, broadcast to the sections once per click. */
type TreeCommand = { seq: number; mode: "expand" | "collapse" };

/**
 * A "put this file on screen" request from the tab context menu.
 *
 * `seq` increments per request so the same file can be revealed twice — the
 * second click has to re-expand what the reader collapsed in between.
 *
 * `auto` marks VS Code's `explorer.autoReveal`: the request came from switching
 * editor tabs, so it may select and scroll but must not clear the reader's
 * filter or steal focus from the editor.
 */
export type FileReveal = { repoId: string | null; path: string; seq: number; auto?: boolean };

/**
 * Whether a request targets this section.
 *
 * A tab restored from before repositories were listed has no `repoId`; it was
 * opened when the target root was the only section there was, so it means
 * `root`.
 */
function revealTargets(revealId: string | null, repoId: string): boolean {
  return revealId === repoId || (revealId === null && repoId === "root");
}

/**
 * Expansion memory for one session, keyed by target + repository.
 *
 * VS Code keeps each tree view's expansion in its view state for the lifetime
 * of the window; the tree here lives inside a section component that is
 * unmounted when the repository list is re-read or the target switches. Keeping
 * the set at module scope is the smallest thing that survives those remounts —
 * it is not persisted, because a new window should start collapsed.
 */
const expansionMemory = new Map<string, Set<string>>();

function expansionKey(target: ExplorerTarget, repoId: string): string {
  return `${target}:${repoId}`;
}

export function FilePanel({
  target,
  repos,
  pending,
  error,
  refreshToken,
  selected,
  reveal,
  actions,
  onOpen,
  strings,
}: {
  target: ExplorerTarget;
  /** Null while the repository list is still being read. */
  repos: ExplorerRepoEntry[] | null;
  pending: boolean;
  /** Set when the repository list itself could not be read. */
  error: string | null;
  refreshToken: number;
  /**
   * The file tab on screen. The repository is part of it: two checkouts under
   * one task directory both have a `src/main.ts`, and only the open one may be
   * highlighted.
   */
  selected: { repoId: string | null; path: string } | null;
  /** One-shot reveal request from the tab menu; see `FileReveal`. */
  reveal?: FileReveal | null;
  /** Row context menu commands; resolved against the row's own repository. */
  actions?: {
    onCopyPath: (repoId: string, path: string) => void;
    onCopyRelativePath: (path: string) => void;
    onShowInFolder: (repoId: string, path: string) => void;
    /** Batch copy for a multi-row selection; see `FileTreeActions`. */
    onCopyPaths?: (repoId: string, paths: string[]) => void;
    onNewEntry?: (repoId: string, parentDir: string, kind: "file" | "directory") => void;
    onRenameEntry?: (repoId: string, path: string) => void;
    onDeleteEntry?: (repoId: string, path: string, isDir: boolean) => void;
    onMoveEntry?: (repoId: string, path: string, targetDir: string) => void;
  };
  onOpen: (repoId: string, path: string, options?: FileOpenOptions) => void;
  strings: ExplorerStrings;
}) {
  const [filter, setFilter] = useState("");
  const [command, setCommand] = useState<TreeCommand>({ seq: 0, mode: "expand" });
  /** Collapsed sections, by repository id. Every section starts open. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  /**
   * Within-directory order. Panel-level, like the filter: two checkouts open
   * side by side that sorted differently would be indefensible. Persisted,
   * because a sort order is a preference rather than a scroll position.
   */
  const [sortMode, setSortMode] = useState<FileSortMode>(() => readFileSortMode());

  const cycleSort = () => {
    const next = nextFileSortMode(sortMode);
    // Written outside the state updater: `setState` may run it twice, and a
    // preference should be written once.
    writeFileSortMode(next);
    setSortMode(next);
  };

  const toggleSection = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * A reveal has to clear the two things that would hide its row: a filter the
   * file does not match, and a collapsed section. Both are panel-level state, so
   * this is the only place that can do it.
   *
   * An automatic reveal (the editor switched tabs) deliberately leaves the
   * filter alone: VS Code does not silently discard what the user typed into the
   * explorer's search box just because another file was opened.
   */
  useEffect(() => {
    if (!reveal) return;
    const repoId = reveal.repoId;
    if (!reveal.auto) setFilter("");
    setCollapsed((previous) => {
      if (repoId === null || !previous.has(repoId)) return previous;
      const next = new Set(previous);
      next.delete(repoId);
      return next;
    });
  }, [reveal]);

  if (error) return <p className="px-3 py-4 text-body text-muted-foreground">{error}</p>;
  if (pending || repos === null) {
    return <p className="px-3 py-4 text-body text-muted-foreground">{strings.loading}</p>;
  }
  if (repos.length === 0) {
    return <p className="px-3 py-4 text-body text-muted-foreground">{strings.emptyTree}</p>;
  }

  // One repository needs no header: the section title would only repeat the
  // window's own subtitle. Two or more get one each, plus the collapse toggle.
  const showHeaders = repos.length > 1;

  return (
    <>
      <div className="flex items-center gap-0.5 pr-2">
        <div className="min-w-0 flex-1">
          <FilterInput
            value={filter}
            onChange={setFilter}
            label={strings.filterFiles}
            placeholder={strings.filterFilesPlaceholder}
            clearLabel={strings.clearFilter}
          />
        </div>
        {/* VS Code's explorer title bar puts these next to the filter; the sort
            switch is the same "one panel, one setting" scope as the other two —
            it applies to every section at once. */}
        <TreeActionButton
          label={`${strings.fileSort}: ${
            sortMode === "type" ? strings.fileSortType : strings.fileSortName
          }`}
          onClick={cycleSort}
        >
          <ArrowUpDown className="size-3" aria-hidden="true" />
        </TreeActionButton>
        <TreeActionButton
          label={strings.expandAll}
          onClick={() => setCommand((previous) => ({ seq: previous.seq + 1, mode: "expand" }))}
        >
          <ListChevronsUpDown className="size-3" aria-hidden="true" />
        </TreeActionButton>
        <TreeActionButton
          label={strings.collapseAll}
          onClick={() => setCommand((previous) => ({ seq: previous.seq + 1, mode: "collapse" }))}
        >
          <ListChevronsDownUp className="size-3" aria-hidden="true" />
        </TreeActionButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {repos.map((repo) => {
          const open = !collapsed.has(repo.id);
          const repoReveal =
            reveal && revealTargets(reveal.repoId, repo.id) ? reveal : null;
          return (
            <div key={repo.id} data-explorer-repo={repo.id}>
              {showHeaders && (
                <button
                  type="button"
                  onClick={() => toggleSection(repo.id)}
                  aria-expanded={open}
                  title={repo.path}
                  className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-accent/40"
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <FolderGit2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate normal-case tracking-normal text-foreground/90">
                    {repo.label}
                  </span>
                  {repo.pending !== null && repo.pending > 0 && (
                    <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-[10px] tabular-nums text-primary">
                      {repo.pending}
                    </span>
                  )}
                </button>
              )}
              {/* Collapsed sections keep their state and their files, exactly
                  like the panel toggle: re-expanding must not re-run the read. */}
              <div className={open ? "block" : "hidden"}>
                <RepoFileSection
                  target={target}
                  repo={repo}
                  filter={filter}
                  command={command}
                  sortMode={sortMode}
                  refreshToken={refreshToken}
                  selectedPath={
                    selected && revealTargets(selected.repoId, repo.id) ? selected.path : null
                  }
                  reveal={repoReveal}
                  actions={
                    actions && {
                      onOpen: (path, options) => onOpen(repo.id, path, options),
                      onCopyPath: (path) => actions.onCopyPath(repo.id, path),
                      onCopyRelativePath: actions.onCopyRelativePath,
                      onShowInFolder: (path) => actions.onShowInFolder(repo.id, path),
                      onCopyPaths: actions.onCopyPaths
                        ? (paths) => actions.onCopyPaths?.(repo.id, paths)
                        : undefined,
                      onNewEntry: actions.onNewEntry
                        ? (parentDir, kind) => actions.onNewEntry?.(repo.id, parentDir, kind)
                        : undefined,
                      onRenameEntry: actions.onRenameEntry
                        ? (path) => actions.onRenameEntry?.(repo.id, path)
                        : undefined,
                      onDeleteEntry: actions.onDeleteEntry
                        ? (path, isDir) => actions.onDeleteEntry?.(repo.id, path, isDir)
                        : undefined,
                      onMoveEntry: actions.onMoveEntry
                        ? (path, targetDir) => actions.onMoveEntry?.(repo.id, path, targetDir)
                        : undefined,
                    }
                  }
                  onOpen={(path, options) => onOpen(repo.id, path, options)}
                  strings={strings}
                />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * One repository's file tree.
 *
 * Exported so a section can be mounted on its own (component tests and the
 * visual harness), which is otherwise awkward: everything around it wants an
 * authenticated window and a live worktree.
 */
export function RepoFileSection({
  target,
  repo,
  filter,
  command,
  sortMode = "name",
  refreshToken,
  selectedPath,
  reveal = null,
  actions,
  onOpen,
  strings,
}: {
  target: ExplorerTarget;
  repo: ExplorerRepoEntry;
  filter: string;
  command: TreeCommand;
  /** Within-directory order, decided by the panel. */
  sortMode?: FileSortMode;
  refreshToken: number;
  selectedPath: string | null;
  /** Reveal request addressed at this repository, or null. */
  reveal?: FileReveal | null;
  actions?: FileTreeActions;
  onOpen: (path: string, options?: FileOpenOptions) => void;
  strings: ExplorerStrings;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [decorations, setDecorations] = useState<ReadonlyMap<string, FileStatusDecoration>>(new Map());
  const [failed, setFailed] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const key = expansionKey(target, repo.id);
  // Collapsed by default: a 5,000-entry repo would otherwise mount 5,000 rows.
  // Restored from the session memory so a remount (repository list re-read,
  // target switch) does not silently fold everything the reader had opened.
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(expansionMemory.get(key) ?? []),
  );

  useEffect(() => {
    expansionMemory.set(key, expanded);
  }, [key, expanded]);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    // Status is a second, independent request: a directory git cannot read
    // (no repository, no binary) still has files worth listing.
    const status = repo.isRepo
      ? window.desktopAPI.explorer.gitStatus(target, { repoId: repo.id })
      : Promise.resolve({ ok: false as const, reason: "no-git" as const });

    void Promise.all([window.desktopAPI.explorer.listFiles(target, { repoId: repo.id }), status]).then(
      ([result, decorations]) => {
        if (cancelled) return;
        if (!result.ok) {
          // A refresh that fails (git lock, directory briefly gone) must not
          // replace a tree the reader is working in with an error line. The old
          // list stays until a read succeeds; only a first read has nothing.
          setFailed(true);
          setFiles((previous) => previous ?? []);
          return;
        }
        setFiles(result.files);
        setTruncated(result.truncated);

        const next = new Map<string, FileStatusDecoration>();
        if (decorations.ok) {
          for (const entry of decorations.entries) {
            next.set(entry.path, {
              status: entry.status,
              untracked: Boolean(entry.untracked),
              // The tree and the change list must agree on what a conflict
              // looks like: `!` in one and `U` in the other is how a conflicted
              // file gets mistaken for a new one.
              conflicted: isConflictStatus(entry.indexStatus, entry.worktreeStatus),
            });
          }
        }
        setDecorations(next);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, repo.id, repo.isRepo, refreshToken]);

  /**
   * Expand-all / collapse-all arrive as a broadcast from the panel, because
   * only the section knows which directories it has. The last sequence number
   * seen is remembered so a late-arriving file list does not replay a command
   * that was already applied.
   */
  const appliedSeq = useRef(0);
  useEffect(() => {
    if (command.seq === appliedSeq.current) return;
    appliedSeq.current = command.seq;
    setExpanded(command.mode === "expand" && files ? parentDirectories(files) : new Set());
  }, [command, files]);

  /**
   * A reveal opens the directories that lead to the file, on top of whatever
   * the reader had open — collapsing them is *their* state, so it is merged
   * rather than replaced.
   */
  useEffect(() => {
    if (!reveal) return;
    const ancestors = parentDirectories([reveal.path]);
    setExpanded((previous) => {
      let changed = false;
      const next = new Set(previous);
      for (const dir of ancestors) {
        if (!next.has(dir)) {
          next.add(dir);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [reveal]);

  const toggle = (path: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (failed && files === null) {
    return <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.loadFailed}</p>;
  }
  if (files === null) return <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.loading}</p>;

  return (
    <>
      <FileTree
        files={files}
        selectedPath={selectedPath}
        filter={filter}
        expanded={expanded}
        reveal={reveal}
        sortMode={sortMode}
        onToggle={toggle}
        decorations={decorations}
        actions={actions}
        onOpen={onOpen}
        strings={strings}
      />
      {truncated && (
        // The count is the useful half: "truncated" alone leaves the reader
        // wondering whether it is 10 files or 10 000.
        <p
          className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground"
          title={`${strings.truncated} · ${files.length}`}
        >
          {strings.truncated} · {files.length}
        </p>
      )}
    </>
  );
}

function TreeActionButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  );
}

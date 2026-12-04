import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GitBranch,
  List,
  ListTree,
} from "@multica/ui/icons";
import type {
  ExplorerCommit,
  ExplorerDiffSide,
  ExplorerFileEntry,
  ExplorerRepoEntry,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import { useExplorerViewPrefs } from "@/stores/explorer-view-prefs";
import { BranchCommitSections } from "./branch-sections";
import { ChangeList } from "./change-list";
import { CommitGraph } from "./commit-graph";
import { FilterInput } from "./filter-input";
import type { ExplorerStrings } from "./strings";

/**
 * The Source Control view: one collapsible section per repository.
 *
 * VS Code lists every open repository here, each with its own change groups and
 * its own graph, and that is the shape a task directory needs too — the daemon
 * checks the repository out at `workdir/<repo>`, so "the window's root" and "the
 * repository" are routinely two different directories. Sections stay mounted
 * once opened: collapsing hides them, exactly like the rail's panels, so
 * re-expanding does not re-run four git commands.
 *
 * The filter and the two switches sit above the sections and apply to all of
 * them; a repo with no repository (`isRepo: false`) is left out entirely rather
 * than shown as a broken one.
 */
export function ChangesPanel({
  target,
  repos,
  pending,
  error,
  refreshToken,
  selected,
  reveal,
  onOpenDiff,
  onOpenCommitFile,
  onFilesChanged,
  strings,
}: {
  target: ExplorerTarget;
  /** Null while the repository list is still being read. */
  repos: ExplorerRepoEntry[] | null;
  pending: boolean;
  /** Set when the repository list itself could not be read. */
  error: string | null;
  refreshToken: number;
  /** The diff tab on screen, so its row stays highlighted in its own section. */
  selected: { repoId: string; path: string } | null;
  /** One-shot reveal request from the tab menu; see `FileReveal`. */
  reveal?: { repoId: string | null; path: string; seq: number } | null;
  onOpenDiff: (repoId: string, entry: ExplorerFileEntry, base: string | null, side: ExplorerDiffSide) => void;
  onOpenCommitFile: (repoId: string, rev: ExplorerCommit, path: string) => void;
  /**
   * The index or the history moved (a stage, an unstage, a commit). The window
   * bumps its refresh token so the tree's badges and every open diff catch up.
   */
  onFilesChanged?: () => void;
  strings: ExplorerStrings;
}) {
  const view = useExplorerViewPrefs((pref) => pref.changesView);
  const setChangesView = useExplorerViewPrefs((pref) => pref.setChangesView);
  const showUntracked = useExplorerViewPrefs((pref) => pref.showUntracked);
  const toggleShowUntracked = useExplorerViewPrefs((pref) => pref.toggleShowUntracked);
  const setShowUntracked = useExplorerViewPrefs((pref) => pref.setShowUntracked);
  const [filter, setFilter] = useState("");
  /** Collapsed sections, by repository id. Every section starts open. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  /** The reveal handed down to the matching `ChangeList`, to scroll its row. */
  const [rowReveal, setRowReveal] = useState<{
    repoId: string | null;
    path: string;
    seq: number;
  } | null>(null);

  /**
   * A reveal has to undo the three things that can hide its row — the panel
   * filter, a collapsed untracked toggle, and the section itself — before the
   * list can scroll to it.
   */
  useEffect(() => {
    if (!reveal) return;
    setFilter("");
    setShowUntracked(true);
    const repoId = reveal.repoId;
    setCollapsed((previous) => {
      if (repoId === null || !previous.has(repoId)) return previous;
      const next = new Set(previous);
      next.delete(repoId);
      return next;
    });
    setRowReveal({ repoId, path: reveal.path, seq: reveal.seq });
  }, [reveal, setShowUntracked]);

  if (error) return <p className="px-3 py-4 text-body text-muted-foreground">{error}</p>;
  if (pending || repos === null) {
    return <p className="px-3 py-4 text-body text-muted-foreground">{strings.loading}</p>;
  }

  const gitRepos = repos.filter((repo) => repo.isRepo);
  if (gitRepos.length === 0) {
    return <p className="px-3 py-4 text-body text-muted-foreground">{strings.noRepos}</p>;
  }

  const toggleSection = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 pr-2">
        <div className="min-w-0 flex-1">
          <FilterInput
            value={filter}
            onChange={setFilter}
            label={strings.filterChanges}
            placeholder={strings.filterChangesPlaceholder}
            clearLabel={strings.clearFilter}
          />
        </div>
        {/* VS Code hides this in the view's "…" menu; it is a first-class
            control here because untracked build output is what makes a change
            set unreadable. */}
        <button
          type="button"
          onClick={toggleShowUntracked}
          aria-pressed={showUntracked}
          aria-label={strings.showUntracked}
          title={strings.showUntracked}
          className={[
            "shrink-0 rounded p-1 transition-colors",
            showUntracked ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          ].join(" ")}
        >
          {showUntracked ? (
            <Eye className="size-3" aria-hidden="true" />
          ) : (
            <EyeOff className="size-3" aria-hidden="true" />
          )}
        </button>
        <div className="flex shrink-0 items-center rounded-md bg-muted/50 p-0.5">
          <ViewModeButton
            active={view === "list"}
            label={strings.viewAsList}
            onClick={() => setChangesView("list")}
          >
            <List className="size-3" aria-hidden="true" />
          </ViewModeButton>
          <ViewModeButton
            active={view === "tree"}
            label={strings.viewAsTree}
            onClick={() => setChangesView("tree")}
          >
            <ListTree className="size-3" aria-hidden="true" />
          </ViewModeButton>
        </div>
      </div>

      {/*
       * A column, not a plain scroll box: the last repository's graph takes the
       * leftover height. Before this, a short change set under a short graph
       * left half the sidebar blank — it looked like a panel that had failed to
       * load, and there was nothing to collapse. Letting the graph grow fills
       * that space with more commits instead of nothing.
       */}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {gitRepos.map((repo, index) => {
          const open = !collapsed.has(repo.id);
          const last = index === gitRepos.length - 1;
          const grow = open && last;
          return (
            <section
              key={repo.id}
              data-explorer-changes-repo={repo.id}
              className={grow ? "flex min-h-0 flex-1 flex-col" : "shrink-0"}
            >
              <button
                type="button"
                onClick={() => toggleSection(repo.id)}
                aria-expanded={open}
                title={repo.path}
                className="flex w-full shrink-0 items-center gap-1.5 px-2 py-1 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-accent/40"
              >
                {open ? (
                  <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate normal-case tracking-normal text-foreground/90">
                  {repo.label}
                </span>
                {repo.branch && (
                  <span className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1 text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                    {repo.branch}
                  </span>
                )}
                {repo.pending !== null && repo.pending > 0 && (
                  <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-[10px] font-normal normal-case tracking-normal tabular-nums text-primary">
                    {repo.pending}
                  </span>
                )}
              </button>
              <div className={open ? (grow ? "flex min-h-0 flex-1 flex-col" : "block") : "hidden"}>
                {/* The change list is content-sized: it scrolls as part of the
                    panel, so the graph is the one element that may take slack. */}
                <div className="shrink-0">
                  <ChangeList
                    target={target}
                    repoId={repo.id}
                    refreshToken={refreshToken}
                    filter={filter}
                    view={view}
                    showUntracked={showUntracked}
                    selectedPath={selected?.repoId === repo.id ? selected.path : null}
                    reveal={
                      rowReveal && (rowReveal.repoId === repo.id || (rowReveal.repoId === null && repo.id === "root"))
                        ? rowReveal
                        : null
                    }
                    onOpenDiff={(entry, base, side) => onOpenDiff(repo.id, entry, base, side)}
                    onFilesChanged={onFilesChanged}
                    strings={strings}
                  />
                </div>
                {/* Order is the story of the working tree, top to bottom:
                    edits not yet committed, commits not yet pushed, commits
                    pushed but still only on this branch, then older history. */}
                <BranchCommitSections
                  target={target}
                  repoId={repo.id}
                  refreshToken={refreshToken}
                  onOpenCommitFile={(rev, path) => onOpenCommitFile(repo.id, rev, path)}
                  strings={strings}
                />
                <CommitGraph
                  target={target}
                  repoId={repo.id}
                  refreshToken={refreshToken}
                  fill={grow}
                  onOpenCommitFile={(rev, path) => onOpenCommitFile(repo.id, rev, path)}
                  strings={strings}
                />
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ViewModeButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={[
        "rounded p-1 transition-colors",
        active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

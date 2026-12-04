import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  BookOpen,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  FileText,
  GitBranch,
  ListEnd,
  ListX,
  LocateFixed,
  Package,
  Pin,
  RefreshCw,
  Search,
  X,
  XCircle,
} from "@multica/ui/icons";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@multica/ui/components/ui/context-menu";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import type {
  ExplorerCommit,
  ExplorerDiffSide,
  ExplorerFileEntry,
  ExplorerFilePair,
  ExplorerRepoEntry,
  ExplorerRootInfo,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import type { ExplorerWindowContext } from "../../../../shared/explorer-window";
import {
  TASK_TAB_ID,
  explorerTabId,
  loadExplorerTabs,
  saveExplorerTabs,
  useExplorerTabs,
  type ExplorerTab,
} from "@/stores/explorer-tabs";
import { useExplorerViewPrefs } from "@/stores/explorer-view-prefs";
import { ChangesPanel } from "./changes-panel";
import { DiffView } from "./diff-view";
import { FilePanel } from "./file-panel";
import { EntryPrompt, type PromptRequest } from "./entry-prompt";
import { joinPath, nameOf, renamedPath, writeFailureText } from "./entry-ops";
import { countProblems, groupProblems } from "./problems";
import { ProblemsPanel, useProblemMarkers } from "./problems-panel";
import { FileViewer } from "./file-viewer";
import { SearchPanel } from "./search-panel";
import { SidebarResizer } from "./sidebar-resizer";
import { useExplorerStrings, type ExplorerStrings } from "./strings";
import { computeTabLabels } from "./tab-labels";
import {
  navigateHistory,
  nextMru,
  pushHistory,
  pushMru,
  type History,
} from "./tab-history";
import { locateInRepos } from "./repository-locate";
import { diffTabKey, encodeDiffTarget, parseDiffTarget } from "./diff-target";
import { FileTimeline } from "./timeline";
import { IssueWindow } from "../issue-window";
import { TRAFFIC_LIGHT_CLEARANCE } from "../window-toolbar";

/**
 * The task explorer window.
 *
 * Layout mirrors the main window's shell structurally (56px rail, 40px drag/tab
 * bar, inset rounded canvas) without reusing `DesktopShell` — that component is
 * welded to `tab-store`'s workspace groups, the app rail, global shortcuts and
 * the search command, none of which belong in a single-task workbench.
 */

type PanelMode = "files" | "changes" | "search" | "problems";

/**
 * Id of the content region the tab strip controls. `aria-controls` needs a
 * stable target, and there is exactly one panel per window, so a constant is
 * enough; the tabs themselves are numbered by position.
 */
const TABPANEL_ID = "explorer-tabpanel";

/** Tab element id, by position in the strip. */
function tabElementId(index: number): string {
  return `explorer-tab-${index}`;
}

/**
 * A one-shot "put this file on screen" request for a sidebar panel.
 *
 * `seq` increments per request so the same file can be revealed twice — the
 * second click has to expand the folder again after the reader collapsed it,
 * and an unchanged value would be a no-op.
 */
type RevealTarget = { repoId: string | null; path: string; seq: number };

/**
 * The file a tab points at, without the extra state the diff kinds pack after a
 * NUL (`path\0base`, `path\0rev`).
 */
function tabRelativePath(tab: ExplorerTab): string {
  return (tab.path ?? "").split("\u0000")[0] ?? "";
}

export function ExplorerWindow({ context }: { context: ExplorerWindowContext }) {
  const user = useAuthStore((state) => state.user);
  const isLoading = useAuthStore((state) => state.isLoading);
  const strings = useExplorerStrings();

  if (isLoading) {
    // The window is already on screen (the main process shows it immediately),
    // so this is the first thing the user sees. Drawing the shell — rail,
    // sidebar, pane — makes it read as "opening" rather than as a blank window
    // that failed to load; auth bootstrap is one request away from this being
    // replaced by the real thing.
    return (
      <ExplorerFrame strings={strings}>
        <div className="flex h-full min-h-0 flex-col">
          <div className="h-9 shrink-0" />
          <div className="flex min-h-0 flex-1">
            <div className="w-14 shrink-0" />
            <div className="mr-2 mb-2 flex min-h-0 flex-1 overflow-hidden rounded-page bg-page-canvas shadow-[var(--page-shadow,var(--surface-shadow))] ring-1 ring-page-border">
              <div className="w-[280px] shrink-0 border-r border-border" />
              <div className="flex flex-1 items-center justify-center gap-3 text-body text-muted-foreground">
                <MulticaIcon mode="think" size={24} />
                <span>{strings.loading}</span>
              </div>
            </div>
          </div>
        </div>
      </ExplorerFrame>
    );
  }

  if (!user) {
    return (
      <ExplorerFrame strings={strings}>
        <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
          <p className="text-body text-muted-foreground">{strings.signInRequired}</p>
          <Button variant="outline" onClick={() => window.desktopAPI.closeWindow()}>
            {strings.closeWindow}
          </Button>
        </div>
      </ExplorerFrame>
    );
  }

  return <ExplorerBody context={context} strings={strings} />;
}

function ExplorerFrame({
  children,
  strings,
}: {
  children: ReactNode;
  strings: ExplorerStrings;
}) {
  return (
    <div
      data-explorer-window="true"
      className="flex h-screen min-h-0 flex-col bg-app-shell text-foreground"
    >
      {/* The rail sits under the traffic lights, so only the top bar is draggable
          here; the native controls are centred on it by the window options. */}
      <header className="flex h-10 shrink-0 items-center">
        <div
          className="h-full shrink-0"
          style={{ width: TRAFFIC_LIGHT_CLEARANCE, WebkitAppRegion: "drag" } as CSSProperties}
        />
        <div className="min-w-0 flex-1 truncate px-2 text-caption text-muted-foreground">
          {strings.taskDetail}
        </div>
        <div
          className="h-full flex-1"
          style={{ WebkitAppRegion: "drag" } as CSSProperties}
        />
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

function ExplorerBody({
  context,
  strings,
}: {
  context: ExplorerWindowContext;
  strings: ExplorerStrings;
}) {
  const [panel, setPanel] = useState<PanelMode>("files");
  /**
   * Panels that have been shown at least once.
   *
   * They are only *hidden* after that, never unmounted: each panel fetches on
   * mount (`listFiles` + `gitStatus`, or `repos` + `status` + log), so toggling
   * the rail icon used to re-run four git commands and re-render the tree from
   * scratch — visible as a "loading" flash on every switch. Mounting lazily
   * keeps the first paint as cheap as it was.
   */
  const [mountedPanels, setMountedPanels] = useState<PanelMode[]>(["files"]);
  const [rootInfo, setRootInfo] = useState<ExplorerRootInfo | null>(null);
  const [rootError, setRootError] = useState<string | null>(null);
  /**
   * The repositories under the active target, read once per refresh and shared
   * by both panels: the file tree needs them to know what it is listing, and
   * the source-control view needs one section per repository.
   */
  const [repos, setRepos] = useState<ExplorerRepoEntry[] | null>(null);
  const [reposError, setReposError] = useState<string | null>(null);
  const [reposPending, setReposPending] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const initialized = useRef(false);

  const selectPanel = useCallback((next: PanelMode) => {
    setPanel(next);
    setMountedPanels((previous) => (previous.includes(next) ? previous : [...previous, next]));
  }, []);

  /**
   * A write already happened on disk: the tree, the change list and every
   * viewer's blob are now stale. One token drives all three, so bumping it is
   * the whole "reload what you are looking at" story. It is also handed to the
   * viewers themselves, because a rename applied from inside the editor must
   * reach the tree *and* the other panes showing the same file.
   */
  const refreshFiles = useCallback(() => setRefreshToken((value) => value + 1), []);

  const storedSidebarWidth = useExplorerViewPrefs((pref) => pref.sidebarWidth);
  const setSidebarWidth = useExplorerViewPrefs((pref) => pref.setSidebarWidth);
  const resetSidebarWidth = useExplorerViewPrefs((pref) => pref.resetSidebarWidth);
  // Dragging tracks the cursor in local state and only persists on release; see
  // `SidebarResizer`. Kept in sync with the store for the non-drag paths
  // (double-click reset, arrow keys).
  const [sidebarWidth, setLiveSidebarWidth] = useState(storedSidebarWidth);
  /** Last width seen during a drag; `onCommit` reads it after the pointer is up. */
  const liveSidebarWidth = useRef(storedSidebarWidth);
  useEffect(() => {
    liveSidebarWidth.current = storedSidebarWidth;
    setLiveSidebarWidth(storedSidebarWidth);
  }, [storedSidebarWidth]);

  const tabs = useExplorerTabs((state) => state.tabs);
  /**
   * Diagnostics, read from the marker service.
   *
   * Held here rather than inside the panel because the rail badge needs the
   * same numbers: a badge that disagrees with the list it opens is worse than
   * no badge.
   */
  const problemMarkers = useProblemMarkers(refreshToken);
  const problemTotal = countProblems(groupProblems(problemMarkers)).total;  const activeId = useExplorerTabs((state) => state.activeId);
  const openTab = useExplorerTabs((state) => state.open);
  const closeTab = useExplorerTabs((state) => state.close);
  const closeOtherTabs = useExplorerTabs((state) => state.closeOtherTabs);
  const closeTabsToRight = useExplorerTabs((state) => state.closeTabsToRight);
  const closeAllTabs = useExplorerTabs((state) => state.closeAll);
  const closeUnpinnedTabs = useExplorerTabs((state) => state.closeUnpinned);
  const moveTab = useExplorerTabs((state) => state.moveTab);
  const promoteTab = useExplorerTabs((state) => state.promote);
  const activate = useExplorerTabs((state) => state.activate);

  // Restore once, then persist on every change. Scoped to this issue, and kept
  // out of `multica_tabs` so the main window's tab list is never touched.
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const saved = loadExplorerTabs(context.issueId);
    const taskTab: ExplorerTab = { id: TASK_TAB_ID, kind: "task", title: strings.taskDetail };
    const restored = saved?.tabs.filter((tab) => tab.id !== TASK_TAB_ID) ?? [];
    useExplorerTabs.getState().reset([taskTab, ...restored], saved?.activeId ?? TASK_TAB_ID);
  }, [context.issueId, strings.taskDetail]);

  useEffect(() => {
    return useExplorerTabs.subscribe((state) => {
      saveExplorerTabs(context.issueId, state.tabs, state.activeId);
    });
  }, [context.issueId]);

  // D13: an agent may rewrite files while this window is in the background, so
  // regaining focus re-reads the root info and the active surface.
  useEffect(() => {
    const onFocus = () => setRefreshToken((value) => value + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  /**
   * VS Code's view shortcuts: `Ctrl+Shift+E` for the explorer, `Ctrl+Shift+G`
   * for source control. Small thing, but this window *is* the editor's
   * replacement for a task, and hands reach for them.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "e") {
        event.preventDefault();
        selectPanel("files");
      } else if (key === "g") {
        event.preventDefault();
        selectPanel("changes");
      } else if (key === "f") {
        // VS Code's `Ctrl+Shift+F`: the search view.
        event.preventDefault();
        selectPanel("search");
      } else if (key === "m") {
        // Vim's "messages" in VS Code, `Ctrl+Shift+M` there: the Problems view.
        event.preventDefault();
        selectPanel("problems");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectPanel]);

  useEffect(() => {
    let cancelled = false;
    void window.desktopAPI.explorer.rootInfo().then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setRootError(strings.loadFailed);
        return;
      }
      setRootError(null);
      setRootInfo(result);
      if (!result.worktree && result.project) selectPanel("changes");
    });
    return () => {
      cancelled = true;
    };
  }, [refreshToken, strings, selectPanel]);

  const target: ExplorerTarget = rootInfo?.defaultTarget ?? "worktree";

  useEffect(() => {
    let cancelled = false;
    // Silent refresh: `reposPending` is only ever true for the first read.
    // Flipping it back on a focus regain unmounted the whole tree (the panel
    // shows "loading" while pending), which is what made an alt-tab feel like a
    // full reload and lose every expanded folder.
    void window.desktopAPI.explorer.repos(target).then((result) => {
      if (cancelled) return;
      setReposPending(false);
      if (!result.ok) {
        setRepos((previous) => previous ?? []);
        setReposError((previous) => (previous ? previous : result.reason === "no-git" ? strings.noGit : strings.loadFailed));
        return;
      }
      setReposError(null);
      setRepos(result.repos);
    });
    return () => {
      cancelled = true;
    };
  }, [target, refreshToken, strings]);

  const openFile = useCallback(
    (repoId: string, path: string, options?: { preview?: boolean }) => {
      openTab(
        {
          id: explorerTabId("file", path, repoId),
          kind: "file",
          title: path,
          path,
          repoId,
        },
        // A tree click is a glance, so it opens as a preview tab; the second
        // click of a double click, and every menu command, passes `false` and
        // opens the file for good.
        { preview: options?.preview !== false },
      );
    },
    [openTab],
  );

  /**
   * A search hit. The tab is keyed by path alone, so a second hit in the same
   * file reuses the tab and only moves the caret — that is what VS Code does,
   * and it keeps the tab strip from growing one entry per match.
   */
  const openMatch = useCallback(
    (repoId: string, path: string, line: number, column: number) => {
      openTab({
        id: explorerTabId("file", path, repoId),
        kind: "file",
        title: path,
        path,
        repoId,
        line,
        column,
      });
    },
    [openTab],
  );

  /**
   * A symbol's definition.
   *
   * Only the main process can say which root an absolute path belongs to, so
   * the classification comes back first and decides the tab kind: an ordinary
   * file tab inside the checkout (relative path, tree reveal, diff all apply),
   * an `external` tab outside it (badge, no write-shaped commands). A jump
   * within the same file reuses its tab and only moves the caret.
   */
  const openLocation = useCallback(
    async (location: { absolutePath: string; line: number; column: number }) => {
      const result = await window.desktopAPI.explorer.classify(location.absolutePath);
      if (!result.ok) return;
      const { path: absolute, origin, relative } = result.location;

      if (origin === "worktree" && relative) {
        /*
         * `relative` comes back relative to the *window root*, while a tab is
         * identified by "repository + path inside that repository" and the tree
         * lists files the same way. Using the raw value meant a jumped-to file
         * became a second tab beside the one the tree had opened, never got
         * selected in the tree, and lost its `autoReveal`.
         */
        const home = locateInRepos(repos, relative);
        const path = home?.path ?? relative;
        const repoId = home?.repoId ?? null;
        openTab({
          id: explorerTabId("file", path, repoId),
          kind: "file",
          title: path,
          path,
          repoId,
          line: location.line,
          column: location.column,
        });
        return;
      }

      openTab({
        id: explorerTabId("external", absolute),
        kind: "external",
        title: absolute,
        path: absolute,
        external: { origin },
        line: location.line,
        column: location.column,
      });
    },
    [openTab, repos],
  );

  /**
   * A working-tree or staged diff.
   *
   * `side` is part of both the tab key and the packed path: a file that is
   * staged and then edited again has two different diffs (HEAD↔index and
   * HEAD↔disk), and keying them on the path alone made the second click focus
   * the first tab — the staged half was unreachable.
   */
  const openDiff = useCallback(
    (repoId: string, entry: ExplorerFileEntry, base: string | null, side: ExplorerDiffSide = "worktree") => {
      openTab({
        id: explorerTabId("diff", diffTabKey(entry.path, side), repoId),
        kind: "diff",
        title: side === "index" ? `${entry.path}${strings.stagedDiffSuffix}` : entry.path,
        path: encodeDiffTarget(entry.path, base, side),
        repoId,
      });
    },
    [openTab, strings.stagedDiffSuffix],
  );

  /**
   * A diff pinned to one commit. The tab id carries the revision so two
   * revisions of the same file are two tabs, and its `path` reuses the `diff`
   * kind's NUL convention for "path plus the thing to compare against".
   */
  const openCommitDiff = useCallback(
    (repoId: string | null, rev: ExplorerCommit, path: string) => {
      openTab({
        id: explorerTabId("commit", `${path}\u0000${rev.hash}`, repoId),
        kind: "commit",
        title: `${baseName(path)} · ${rev.shortHash}`,
        path: `${path}\u0000${rev.hash}`,
        repoId,
      });
    },
    [openTab],
  );

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.id === activeTab?.id));

  /**
   * `Ctrl+\` — the second editor group.
   *
   * Only the tab id is stored: the split shows exactly one tab, and it is
   * rendered from the same store, so the two groups can never disagree about a
   * file's content. A split whose tab has since been closed falls back to
   * nothing rather than to a blank pane.
   */
  const [splitId, setSplitId] = useState<string | null>(null);
  const splitTab = splitId === null ? null : (tabs.find((tab) => tab.id === splitId) ?? null);
  useEffect(() => {
    if (splitId !== null && !tabs.some((tab) => tab.id === splitId)) setSplitId(null);
  }, [splitId, tabs]);

  /**
   * `Alt+←/→` and `Ctrl+Tab`.
   *
   * Two refs, because the two orders are different (see `tab-history.ts`).
   * `navigating` is what stops a history walk from being recorded as a new
   * visit — without it `Alt+→` could never fire: going back would truncate the
   * forward branch before the reader reached it.
   */
  const historyRef = useRef<History>({ entries: [], index: -1 });
  const mruRef = useRef<string[]>([]);
  const navigating = useRef(false);
  useEffect(() => {
    if (!activeTab) return;
    mruRef.current = pushMru(mruRef.current, activeTab.id);
    if (navigating.current) {
      navigating.current = false;
      return;
    }
    historyRef.current = pushHistory(historyRef.current, activeTab.id);
  }, [activeTab]);

  /**
   * The navigation chords themselves.
   *
   * `Ctrl+K U` is a two-stroke chord in VS Code. Only the arming stroke is
   * remembered here (for a second), which is enough for the one chord this
   * window has and avoids a keybinding service for it.
   */
  const chordArmed = useRef<number | null>(null);
  useEffect(() => {
    const isOpen = (id: string) => tabs.some((tab) => tab.id === id);
    const onKeyDown = (event: KeyboardEvent) => {
      const bare = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : 1;
        const result = navigateHistory(historyRef.current, step, isOpen);
        historyRef.current = result.history;
        // Nothing to go to: leave the history untouched and do not "navigate"
        // to the tab already on screen.
        if (!result.id) return;
        navigating.current = true;
        activate(result.id);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === "Tab") {
        event.preventDefault();
        const next = nextMru(mruRef.current, activeId, isOpen);
        if (next) {
          navigating.current = true;
          activate(next);
        }
        return;
      }

      // `Ctrl+\`: split or unsplit. VS Code splits the editor you are looking
      // at, which is the only sensible choice when the group holds one tab.
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === "\\") {
        event.preventDefault();
        setSplitId((current) => (current === null ? (activeId === TASK_TAB_ID ? null : activeId) : null));
        return;
      }

      // Second stroke of `Ctrl+K U`.
      if (bare && chordArmed.current !== null) {
        const armedAt = chordArmed.current;
        chordArmed.current = null;
        if (event.key.toLowerCase() === "u" && Date.now() - armedAt < 1_500) {
          event.preventDefault();
          closeUnpinnedTabs();
          return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        chordArmed.current = Date.now();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tabs, activeId, activate, closeUnpinnedTabs]);

  /** Stable across renders unless the repository list itself changes. */
  const repoLabelFor = useCallback(
    (repoId: string | null) => repos?.find((repo) => repo.id === repoId)?.label ?? null,
    [repos],
  );

  /**
   * The change-list row that the visible tab belongs to.
   *
   * Both diff tab kinds pack extra state after a NUL (`path\0base`,
   * `path\0rev`), so the path has to be split back off before it can be
   * compared with a `ExplorerFileEntry.path`. The repository comes along too:
   * the same relative path can be listed in two sections.
   */
  const activeChange =
    activeTab && (activeTab.kind === "diff" || activeTab.kind === "commit") && activeTab.repoId
      ? { repoId: activeTab.repoId, path: (activeTab.path ?? "").split("\u0000")[0] ?? "" }
      : null;

  /** The file tab whose history the sidebar timeline shows, if any. */
  const activeFileTab = activeTab?.kind === "file" ? activeTab : null;

  /**
   * What the search panel's "仅选中项" switch scopes to: the file the reader is
   * looking at. `external` tabs are excluded on purpose — a symbol jump into
   * `$GOROOT` is outside every repository this search runs over, so scoping to
   * it would ask ripgrep for a path that is not under its root.
   */
  const searchSelection =
    activeTab?.kind === "file" && typeof activeTab.path === "string" && activeTab.path.length > 0
      ? { repoId: activeTab.repoId ?? "root", path: activeTab.path }
      : null;

  /**
   * "Reveal" requests coming from the tab context menu.
   *
   * The sidebar panels own their expand/collapse, filter and scroll state, so
   * these cannot be expressed as "open this path" — they travel as a one-shot
   * signal that the panel consumes. `seq` makes two reveals of the same file
   * two events; without it, asking again after collapsing the folder would do
   * nothing at all.
   */
  const [fileReveal, setFileReveal] = useState<RevealTarget | null>(null);
  const [changeReveal, setChangeReveal] = useState<RevealTarget | null>(null);

  const copyTabPath = useCallback(
    async (tab: ExplorerTab) => {
      // An external tab already holds the absolute path — the main process sent
      // it — so it is copied directly. Asking `absolutePath` for it would be
      // refused, correctly: that channel only resolves paths inside the root.
      if (tab.kind === "external") {
        await writeClipboard(tab.path ?? "");
        return;
      }
      const path = tabRelativePath(tab);
      if (!path) return;
      // The absolute form only exists in the main process, which also means a
      // copy of a path outside the task directory is impossible by construction.
      const result = await window.desktopAPI.explorer.absolutePath(target, path, {
        repoId: tab.repoId ?? null,
      });
      if (!result.ok) return;
      await writeClipboard(result.absolutePath);
    },
    [target],
  );

  const copyTabRelativePath = useCallback(async (tab: ExplorerTab) => {
    const path = tabRelativePath(tab);
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      // See above.
    }
  }, []);

  /**
   * The same three commands for a tree row, which knows its path but not a tab.
   * Kept separate from the tab versions because a row has its repository handed
   * in by the section that rendered it.
   */
  const copyPathFor = useCallback(
    async (repoId: string, path: string) => {
      const result = await window.desktopAPI.explorer.absolutePath(target, path, { repoId });
      if (result.ok) await writeClipboard(result.absolutePath);
    },
    [target],
  );

  const copyRelativePathFor = useCallback(async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      // Nothing to do: the command is a convenience, not a state change.
    }
  }, []);

  /**
   * Copy several rows, one absolute path per line.
   *
   * Resolved per path rather than by string-joining a repo root: the main
   * process is what refuses a path that escapes the task directory, and a batch
   * that skipped that check would be a way around it. `Promise.all` rather than
   * a loop because each resolution is an IPC round trip — sequential, a
   * five-hundred-row selection would take a visible second. Order is preserved
   * by `Promise.all`, and a path that fails to resolve is dropped rather than
   * emitting a blank line.
   */
  const copyPathsFor = useCallback(
    async (repoId: string, paths: string[]) => {
      if (paths.length === 0) return;
      const resolved = await Promise.all(
        paths.map((path) => window.desktopAPI.explorer.absolutePath(target, path, { repoId })),
      );
      const lines = resolved.flatMap((result) => (result.ok ? [result.absolutePath] : []));
      if (lines.length === 0) return;
      await writeClipboard(lines.join("\n"));
    },
    [target],
  );

  const showInFolderFor = useCallback(
    async (repoId: string, path: string) => {
      await window.desktopAPI.explorer.showInFolder(target, path, { repoId });
    },
    [target],
  );

  /**
   * One pending write command, waiting for the name the reader is about to type.
   *
   * All three create/rename flows need exactly one string, so they share one
   * dialog and one state slot rather than three booleans that could disagree.
   * `repoId` rides along because the command has to be addressed to the section
   * that raised it — one window can hold seven checkouts.
   */
  const [pendingEntry, setPendingEntry] = useState<
    | { kind: "create"; repoId: string; parentDir: string; entryKind: "file" | "directory" }
    | { kind: "rename"; repoId: string; path: string }
    | null
  >(null);
  /** Message from the last failed attempt; the dialog stays open while set. */
  const [entryError, setEntryError] = useState<string | null>(null);

  const promptNewEntry = useCallback(
    (repoId: string, parentDir: string, entryKind: "file" | "directory") => {
      setEntryError(null);
      setPendingEntry({ kind: "create", repoId, parentDir, entryKind });
    },
    [],
  );

  const promptRename = useCallback((repoId: string, path: string) => {
    setEntryError(null);
    setPendingEntry({ kind: "rename", repoId, path });
  }, []);

  /**
   * Run the pending command, then refresh.
   *
   * A failure keeps the dialog open with the reason instead of closing and
   * flashing a toast: the reader is one keystroke away from a valid name, and a
   * message that disappears before they look at it is not an answer.
   */
  const submitEntry = useCallback(
    async (value: string) => {
      if (!pendingEntry) return;
      const explorer = window.desktopAPI.explorer;
      const options = { repoId: pendingEntry.repoId };

      if (pendingEntry.kind === "create") {
        const path = joinPath(pendingEntry.parentDir, value);
        const result = await explorer.createEntry(target, path, {
          ...options,
          kind: pendingEntry.entryKind,
        });
        if (!result.ok) {
          setEntryError(writeFailureText(strings, result.reason, strings.createFailed));
          return;
        }
      } else {
        const nextPath = renamedPath(pendingEntry.path, value);
        if (nextPath !== pendingEntry.path) {
          const result = await explorer.renameEntry(target, pendingEntry.path, nextPath, options);
          if (!result.ok) {
            setEntryError(writeFailureText(strings, result.reason, strings.renameFailed));
            return;
          }
        }
      }

      setPendingEntry(null);
      setEntryError(null);
      // The tree re-reads on the next token; the file that was just created is
      // also opened so the reader can start typing into it, like VS Code.
      setRefreshToken((value2) => value2 + 1);
      if (pendingEntry.kind === "create" && pendingEntry.entryKind === "file") {
        openFile(pendingEntry.repoId, joinPath(pendingEntry.parentDir, value), { preview: false });
      }
    },
    [pendingEntry, strings, target, openFile],
  );

  const deleteEntryFor = useCallback(
    async (repoId: string, path: string, isDir: boolean) => {
      // A native confirm rather than a custom dialog: this is the one command
      // that destroys something, and the OS dialog is the one the reader
      // already knows how to answer.
      const template = isDir ? strings.deleteFolderConfirm : strings.deleteFileConfirm;
      const message = template.replace("{name}", nameOf(path));
      if (!window.confirm(message)) return;

      const result = await window.desktopAPI.explorer.deleteEntry(target, path, { repoId });
      if (!result.ok) {
        window.alert(writeFailureText(strings, result.reason, strings.deleteFailed));
        return;
      }
      if (!result.trashed) window.alert(strings.deleteNoTrash);
      setRefreshToken((value) => value + 1);
    },
    [strings, target],
  );

  const moveEntryFor = useCallback(
    async (repoId: string, path: string, targetDir: string) => {
      const nextPath = targetDir.length === 0 ? nameOf(path) : `${targetDir}/${nameOf(path)}`;
      const result = await window.desktopAPI.explorer.renameEntry(target, path, nextPath, { repoId });
      if (!result.ok) {
        window.alert(writeFailureText(strings, result.reason, strings.moveFailed));
        return;
      }
      setRefreshToken((value) => value + 1);
    },
    [strings, target],
  );

  const showTabInFolder = useCallback(
    async (tab: ExplorerTab) => {
      const path = tabRelativePath(tab);
      if (!path) return;
      await window.desktopAPI.explorer.showInFolder(target, path, { repoId: tab.repoId ?? null });
    },
    [target],
  );

  const revealTabInFiles = useCallback(
    (tab: ExplorerTab) => {
      const path = tabRelativePath(tab);
      if (!path) return;
      selectPanel("files");
      setFileReveal((previous) => ({
        repoId: tab.repoId ?? null,
        path,
        seq: (previous?.seq ?? 0) + 1,
      }));
    },
    [selectPanel],
  );

  const revealTabInChanges = useCallback(
    (tab: ExplorerTab) => {
      const path = tabRelativePath(tab);
      if (!path) return;
      selectPanel("changes");
      setChangeReveal((previous) => ({
        repoId: tab.repoId ?? null,
        path,
        seq: (previous?.seq ?? 0) + 1,
      }));
    },
    [selectPanel],
  );

  /**
   * VS Code's `explorer.autoReveal` (default on): activating an editor tab makes
   * the explorer select and scroll to its file, expanding the folders on the
   * way. It never steals focus and never clears the filter — those are the
   * differences between this and the explicit "reveal in Files view" command.
   */
  const autoRevealedId = useRef<string | null>(null);
  useEffect(() => {
    if (!activeFileTab) return;
    if (autoRevealedId.current === activeFileTab.id) return;
    autoRevealedId.current = activeFileTab.id;
    const path = tabRelativePath(activeFileTab);
    if (!path) return;
    setFileReveal((previous) => ({
      repoId: activeFileTab.repoId ?? null,
      path,
      seq: (previous?.seq ?? 0) + 1,
      auto: true,
    }));
  }, [activeFileTab]);

  /**
   * `Shift+Alt+C` / `Shift+Alt+R`, VS Code's copy-path and show-in-OS
   * shortcuts. Chords (`Ctrl+K Ctrl+Shift+C`) are not bound: this window binds
   * single strokes only, and a half-entered chord would swallow the next key.
   */
  useEffect(() => {
    if (!activeTab) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.shiftKey || !event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key !== "c" && key !== "r") return;
      event.preventDefault();
      if (key === "c") void copyTabPath(activeTab);
      else void showTabInFolder(activeTab);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab, copyTabPath, showTabInFolder]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ExplorerTabBar
        tabs={tabs}
        activeId={activeTab?.id ?? TASK_TAB_ID}
        repoLabel={repoLabelFor}
        onActivate={activate}
        onClose={closeTab}
        onCloseOthers={closeOtherTabs}
        onCloseRight={closeTabsToRight}
        onCloseAll={closeAllTabs}
        onCloseUnpinned={closeUnpinnedTabs}
        onMoveTab={moveTab}
        onPromote={promoteTab}
        onCopyPath={(tab) => void copyTabPath(tab)}
        onCopyRelativePath={(tab) => void copyTabRelativePath(tab)}
        onRevealInFiles={revealTabInFiles}
        onRevealInSourceControl={revealTabInChanges}
        onShowInFolder={(tab) => void showTabInFolder(tab)}
        onRefresh={() => setRefreshToken((value) => value + 1)}
        strings={strings}
      />
      <div className="flex min-h-0 flex-1">
        <ExplorerRail panel={panel} onChange={selectPanel} problemTotal={problemTotal} strings={strings} />
        <div className="mr-2 mb-2 flex min-h-0 flex-1 overflow-hidden rounded-page bg-page-canvas shadow-[var(--page-shadow,var(--surface-shadow))] ring-1 ring-page-border">
          <aside
            className="flex min-w-0 shrink-0 flex-col border-r border-border"
            style={{ width: sidebarWidth }}
          >
            {rootInfo?.worktreeGone && (
              <p className="border-b border-border bg-muted/60 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground">
                {strings.worktreeGone}
              </p>
            )}
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {panel === "files"
                  ? strings.files
                  : panel === "search"
                    ? strings.search
                    : panel === "problems"
                      ? strings.problems
                      : strings.changes}
              </span>
              <span className="truncate pl-2 text-[11px] text-muted-foreground/70" title={rootInfo?.label}>
                {rootInfo?.label ?? ""}
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              {rootError ? (
                <p className="px-3 py-4 text-body text-muted-foreground">{rootError}</p>
              ) : (
                <>
                  {/*
                   * Both panels stay mounted once visited and are toggled with
                   * `hidden`. `hidden` removes them from layout, so the visible
                   * panel still fills the sidebar, while the hidden one keeps
                   * its data, its expand state and its scroll offset.
                   */}
                  <div
                    className={panel === "files" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                    data-explorer-panel="files"
                  >
                    {mountedPanels.includes("files") && (
                      <>
                        <FilePanel
                          target={target}
                          repos={repos}
                          pending={reposPending}
                          error={reposError}
                          refreshToken={refreshToken}
                          selected={
                            activeTab?.kind === "file"
                              ? { repoId: activeTab.repoId ?? null, path: activeTab.path ?? "" }
                              : null
                          }
                          reveal={fileReveal}
                          actions={{
                            onCopyPath: (repoId, path) => void copyPathFor(repoId, path),
                            onCopyRelativePath: (path) => void copyRelativePathFor(path),
                            onShowInFolder: (repoId, path) => void showInFolderFor(repoId, path),
                            onCopyPaths: (repoId, paths) => void copyPathsFor(repoId, paths),
                            onNewEntry: promptNewEntry,
                            onRenameEntry: promptRename,
                            onDeleteEntry: (repoId, path, isDir) =>
                              void deleteEntryFor(repoId, path, isDir),
                            onMoveEntry: (repoId, path, targetDir) =>
                              void moveEntryFor(repoId, path, targetDir),
                          }}
                          onOpen={openFile}
                          strings={strings}
                        />
                        {/*
                         * VS Code's Timeline belongs to the explorer sidebar,
                         * under the tree — not under the editor. It follows the
                         * active file tab; a diff tab leaves it empty rather
                         * than showing history for whatever file was open last.
                         */}
                        {activeFileTab && (
                          <FileTimeline
                            target={target}
                            repoId={activeFileTab.repoId ?? null}
                            path={activeFileTab.path ?? ""}
                            refreshToken={refreshToken}
                            onOpenCommit={(rev) =>
                              openCommitDiff(activeFileTab.repoId ?? null, rev, activeFileTab.path ?? "")
                            }
                            strings={strings}
                          />
                        )}
                      </>
                    )}
                  </div>
                  <div
                    className={panel === "changes" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                    data-explorer-panel="changes"
                  >
                    {mountedPanels.includes("changes") && (
                      // One collapsible section per repository, in the same
                      // vertical order as VS Code's Source Control view:
                      // repository header, change set, graph.
                      <ChangesPanel
                        target={target}
                        repos={repos}
                        pending={reposPending}
                        error={reposError}
                        refreshToken={refreshToken}
                        selected={activeChange}
                        reveal={changeReveal}
                        onOpenDiff={openDiff}
                        onOpenCommitFile={openCommitDiff}
                        onFilesChanged={refreshFiles}
                        strings={strings}
                      />
                    )}
                  </div>
                  <div
                    className={panel === "search" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                    data-explorer-panel="search"
                  >
                    {mountedPanels.includes("search") && (
                      <SearchPanel
                        target={target}
                        repos={repos}
                        pending={reposPending}
                        error={reposError}
                        selection={searchSelection}
                        onOpenMatch={openMatch}
                        onFilesChanged={refreshFiles}
                        strings={strings}
                      />
                    )}
                  </div>
                  <div
                    className={panel === "problems" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                    data-explorer-panel="problems"
                  >
                    {mountedPanels.includes("problems") && (
                      <ProblemsPanel
                        markers={problemMarkers}
                        root={rootInfo?.worktree ?? null}
                        onOpenProblem={(problem) =>
                          // Markers carry the file's absolute path; `openLocation`
                          // is the same entry point a symbol jump uses, so a
                          // diagnostic in a file outside the task still opens.
                          void openLocation({
                            absolutePath: problem.path,
                            line: problem.line,
                            column: problem.column,
                          })
                        }
                        strings={strings}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          </aside>
          <SidebarResizer
            width={sidebarWidth}
            onResize={(width) => {
              liveSidebarWidth.current = width;
              setLiveSidebarWidth(width);
            }}
            onCommit={() => setSidebarWidth(liveSidebarWidth.current)}
            onReset={resetSidebarWidth}
            label={strings.resizeSidebar}
          />
          <section
            role="tabpanel"
            id={TABPANEL_ID}
            aria-labelledby={tabElementId(activeIndex)}
            className="flex min-w-0 flex-1 flex-col overflow-hidden"
          >
            {/*
             * Every open tab stays mounted; only the active one is displayed.
             * Opening a file used to unmount the previous one, so coming back
             * re-read the blob over IPC and rebuilt the Monaco model — the
             * "switching reloads everything" complaint. It also means the
             * editor keeps its scroll position, its find query and its undo
             * stack, which is what an editor tab is expected to do.
             */}
            <div className="flex min-h-0 min-w-0 flex-1">
              <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                {tabs.map((tab) => (
                  <ExplorerTabPane
                    key={tab.id}
                    tab={tab}
                    visible={tab.id === activeTab?.id}
                    context={context}
                    target={target}
                    refreshToken={refreshToken}
                    strings={strings}
                    onOpenLocation={openLocation}
                    onFilesChanged={refreshFiles}
                  />
                ))}
              </div>
              {/* `Ctrl+\`: the second group. It shows one tab, chosen when the
                  split was made; switching it is a matter of splitting again. */}
              {splitTab && (
                <div className="flex min-w-0 flex-1 flex-col border-l border-border">
                  <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border/60 px-2 text-[11px] text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">{splitTab.title}</span>
                    <button
                      type="button"
                      onClick={() => setSplitId(null)}
                      className="rounded p-0.5 hover:bg-accent"
                      aria-label={strings.closeSplit}
                      title={strings.closeSplit}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <ExplorerTabPane
                      // A distinct key: the same file may be on both sides, and
                      // two panes must not share one React instance.
                      key={`split:${splitTab.id}`}
                      tab={splitTab}
                      visible
                      context={context}
                      target={target}
                      refreshToken={refreshToken}
                      strings={strings}
                      onOpenLocation={openLocation}
                      onFilesChanged={refreshFiles}
                    />
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
        {/*
         * One dialog for every "type a name" command. Mounted at the window's
         * root so it covers the sidebar *and* the editor: creating a file from
         * a deep tree row must not open a prompt inside a scrolled panel.
         */}
        {pendingEntry && (
          <EntryPrompt
            request={promptFor(pendingEntry, strings)}
            error={entryError}
            onSubmit={(value) => void submitEntry(value)}
            onCancel={() => {
              setPendingEntry(null);
              setEntryError(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The dialog's copy for the command in flight.
 *
 * Separated from the handler so both the create and rename cases read the same
 * way, and so the destination directory is named in the hint — "New File" alone
 * leaves the reader guessing which of seven checkouts it lands in.
 */
function promptFor(
  pending:
    | { kind: "create"; repoId: string; parentDir: string; entryKind: "file" | "directory" }
    | { kind: "rename"; repoId: string; path: string },
  strings: ExplorerStrings,
): PromptRequest {
  if (pending.kind === "create") {
    return {
      title: pending.entryKind === "file" ? strings.newFile : strings.newFolder,
      label: strings.entryNameLabel,
      initialValue: "",
      confirm: strings.entryPromptConfirm,
      cancel: strings.entryPromptCancel,
      hint: pending.parentDir.length === 0 ? "/" : pending.parentDir,
    };
  }
  return {
    title: strings.renameEntry,
    label: strings.entryNameLabel,
    initialValue: nameOf(pending.path),
    confirm: strings.entryPromptConfirm,
    cancel: strings.entryPromptCancel,
    hint: pending.path,
  };
}

/**
 * One tab's content, kept alive across activation changes.
 *
 * The refresh token is frozen while the tab is hidden: the window bumps it on
 * every focus regain (an agent may have rewritten files), and refreshing ten
 * hidden tabs on each alt-tab would be ten IPC round-trips nobody asked for.
 * On becoming visible again the tab picks up the latest token, which is exactly
 * one refresh — and each pane performs that refresh silently, keeping its
 * current document on screen instead of flashing a spinner.
 */
function ExplorerTabPane({
  tab,
  visible,
  context,
  target,
  refreshToken,
  strings,
  onOpenLocation,
  onFilesChanged,
}: {
  tab: ExplorerTab;
  visible: boolean;
  context: ExplorerWindowContext;
  target: ExplorerTarget;
  refreshToken: number;
  strings: ExplorerStrings;
  onFilesChanged?: () => void;
  onOpenLocation: (location: {
    absolutePath: string;
    line: number;
    column: number;
  }) => Promise<void>;
}) {
  const token = useVisibleRefreshToken(visible, refreshToken);

  return (
    <div
      className={visible ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}
      data-explorer-tab-pane={tab.id}
    >
      {tab.kind === "task" ? (
        <TaskPane context={context} />
      ) : tab.kind === "file" ? (
        <FileViewer
          target={target}
          repoId={tab.repoId ?? null}
          path={tab.path ?? ""}
          revealLine={tab.line ?? null}
          revealColumn={tab.column ?? null}
    refreshToken={token}
            visible={visible}
            strings={strings}
            onOpenLocation={onOpenLocation}
            onFilesChanged={onFilesChanged}
          />
      ) : tab.kind === "external" ? (
        /*
         * A jumped-to file from the standard library or a module. `path` is
         * absolute here, and the viewer switches to the external channel — the
         * ordinary one would reject it as `outside-root`, which is the whole
         * point of keeping the two apart.
         */
        <FileViewer
          target={target}
          path={tab.path ?? ""}
          external={tab.external ?? null}
          revealLine={tab.line ?? null}
          revealColumn={tab.column ?? null}
          refreshToken={token}
          visible={visible}
          strings={strings}
        />
      ) : tab.kind === "commit" ? (
        <CommitDiffPane
          target={target}
          repoId={tab.repoId ?? null}
          path={tab.path ?? ""}
          refreshToken={token}
          visible={visible}
          strings={strings}
        />
      ) : (
        <DiffPane
          target={target}
          repoId={tab.repoId ?? null}
          path={tab.path ?? ""}
          refreshToken={token}
          visible={visible}
          strings={strings}
        />
      )}
    </div>
  );
}

function useVisibleRefreshToken(visible: boolean, token: number): number {
  const [frozen, setFrozen] = useState(token);
  useEffect(() => {
    if (visible) setFrozen(token);
  }, [visible, token]);
  return frozen;
}

/**
 * The task tab reuses the dedicated issue window wholesale: it already wires the
 * workspace slug provider, the single-route router, navigation adapter and the
 * modal registry. The wrapper overrides `h-screen` so it fills the pane instead
 * of the viewport.
 */
function TaskPane({ context }: { context: ExplorerWindowContext }) {
  return (
    <div className="h-full min-h-0 overflow-hidden [&>div]:h-full">
      <IssueWindow
        context={{
          kind: "issue",
          path: context.path,
          title: context.title,
          workspaceSlug: context.workspaceSlug,
          issueId: context.issueId,
        }}
      />
    </div>
  );
}

function DiffPane({
  target,
  repoId,
  path,
  refreshToken,
  visible,
  strings,
}: {
  target: ExplorerTarget;
  repoId: string | null;
  path: string;
  refreshToken: number;
  /** False while the tab is in the background; used only for re-layout. */
  visible: boolean;
  strings: ExplorerStrings;
}) {
  // `path` packs the file, the base commit and the index side (see
  // `diff-target.ts`), so a staged diff stays pinned to what was staged.
  const { filePath, base, side } = parseDiffTarget(path);

  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; pair: ExplorerFilePair } | { status: "error" }
  >({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    // Silent refresh: a token bump (window focus, manual refresh) must not
    // replace a rendered diff with a spinner. Only a tab with nothing on screen
    // shows the loading state.
    setState((previous) => (previous.status === "ready" ? previous : { status: "loading" }));
    // Two documents, not a patch: the diff editor needs the full text of both
    // sides to collapse unchanged regions and to search inside the diff.
    void window.desktopAPI.explorer
      .filePair(target, filePath, { base, side, repoId })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setState({ status: "error" });
          return;
        }
        setState({ status: "ready", pair: result });
      });
    return () => {
      cancelled = true;
    };
  }, [target, repoId, filePath, base, side, refreshToken]);

  if (state.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {strings.loading}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {strings.loadFailed}
      </div>
    );
  }
  return <DiffView pair={state.pair} path={filePath} visible={visible} strings={strings} />;
}

/**
 * A file at one commit against its parent, opened from the timeline or the graph.
 *
 * Both sides come from git objects rather than the working tree, which is why it
 * needs its own channel: `filePair` compares a commit to the disk, and a
 * historical revision is not on disk at all.
 */
function CommitDiffPane({
  target,
  repoId,
  path,
  refreshToken,
  visible,
  strings,
}: {
  target: ExplorerTarget;
  repoId: string | null;
  path: string;
  refreshToken: number;
  visible: boolean;
  strings: ExplorerStrings;
}) {
  const separator = path.indexOf("\u0000");
  const filePath = separator >= 0 ? path.slice(0, separator) : path;
  const rev = separator >= 0 ? path.slice(separator + 1) : "";

  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; pair: ExplorerFilePair } | { status: "error" }
  >({ status: "loading" });

  useEffect(() => {
    if (!rev) {
      setState({ status: "error" });
      return;
    }
    let cancelled = false;
    setState((previous) => (previous.status === "ready" ? previous : { status: "loading" }));
    void window.desktopAPI.explorer.filePairAt(target, filePath, rev, { repoId }).then((result) => {
      if (cancelled) return;
      setState(result.ok ? { status: "ready", pair: result } : { status: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, [target, repoId, filePath, rev, refreshToken]);

  if (state.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {strings.loading}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="flex h-full items-center justify-center text-body text-muted-foreground">
        {strings.loadFailed}
      </div>
    );
  }
  return <DiffView pair={state.pair} path={filePath} visible={visible} strings={strings} />;
}

/** Last path segment, for tab titles. */
function baseName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

/** `[标准库]` / `[依赖]`, or nothing for a file inside the task. */
function externalBadge(tab: ExplorerTab, strings: ExplorerStrings): string | null {
  if (tab.external?.origin === "stdlib") return strings.externalStdlib;
  if (tab.external?.origin === "module") return strings.externalModule;
  return null;
}

/** Clipboard writes fail silently when the window lost focus mid-click. */
async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Nothing to do: the command is a convenience, not a state change.
  }
}

/**
 * Multi-row tab strip.
 *
 * The main window's tab bar scrolls horizontally, which is right for a 56 px
 * tall app chrome. In a dedicated workbench the strip is the only navigation, so
 * a hidden tab is a tab the user forgets exists — wrapping onto a second row
 * keeps every open file visible. There is deliberately no `overflow-x-auto`
 * here: with `flex-wrap` it would never engage and would only clip the row.
 */
function ExplorerTabBar({
  tabs,
  activeId,
  repoLabel,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseRight,
  onCloseAll,
  onCloseUnpinned,
  onMoveTab,
  onPromote,
  onCopyPath,
  onCopyRelativePath,
  onRevealInFiles,
  onRevealInSourceControl,
  onShowInFolder,
  onRefresh,
  strings,
}: {
  tabs: ExplorerTab[];
  activeId: string;
  /** Repository name, used to separate identical paths in two checkouts. */
  repoLabel: (repoId: string | null) => string | null;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseRight: (id: string) => void;
  onCloseAll: () => void;
  onCloseUnpinned: () => void;
  /** Drag-and-drop reorder; `position` decides which side of the target it lands on. */
  onMoveTab: (id: string, targetId: string, position: "before" | "after") => void;
  /** Double click: a preview tab becomes permanent. */
  onPromote: (id: string) => void;
  onCopyPath: (tab: ExplorerTab) => void;
  onCopyRelativePath: (tab: ExplorerTab) => void;
  onRevealInFiles: (tab: ExplorerTab) => void;
  onRevealInSourceControl: (tab: ExplorerTab) => void;
  onShowInFolder: (tab: ExplorerTab) => void;
  onRefresh: () => void;
  strings: ExplorerStrings;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  /**
   * Recomputed for the whole strip whenever the tab list changes — a name that
   * was unique stops being unique the moment another file of the same name
   * opens, and the earlier tab has to grow a description too.
   */
  const labels = useMemo(() => computeTabLabels(tabs, repoLabel), [tabs, repoLabel]);

  /**
   * Drag-and-drop reorder state, kept here rather than in the store: where a tab
   * *would* land is a hover effect, and writing it to the store on every
   * `dragover` would persist a reorder the reader never committed.
   */
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; position: "before" | "after" } | null>(null);
  const endDrag = () => {
    setDragId(null);
    setDropAt(null);
  };

  /**
   * Roving tabindex across the strip, as the tab pattern expects: only the
   * selected tab is a tab stop, and the arrows walk the rest. Focus moves with
   * selection — this strip has no second focus model to keep in sync — and the
   * element is already in the DOM, so it can be focused without waiting for the
   * re-render that follows `onActivate`.
   */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = tabs.findIndex((tab) => tab.id === activeId);
    if (current < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % tabs.length;
        break;
      case "ArrowLeft":
        next = (current - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    const target = tabs[next];
    if (!target) return;
    event.preventDefault();
    onActivate(target.id);
    stripRef.current?.querySelector<HTMLElement>(`[data-tab-index="${next}"]`)?.focus();
  };

  return (
    <header
      className="flex shrink-0 items-start gap-1 pb-1 pr-2 pt-1.5"
      // The strip itself is no-drag; the padding and the empty tail of the last
      // row are what make the window movable, which matters more now that the
      // row can wrap.
      style={{ paddingLeft: TRAFFIC_LIGHT_CLEARANCE, WebkitAppRegion: "drag" } as CSSProperties}
    >
      <div
        ref={stripRef}
        role="tablist"
        aria-label={strings.openTabs}
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
        style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const closable = tab.id !== TASK_TAB_ID;
          const hasOthers = tabs.some((item) => item.id !== TASK_TAB_ID && item.id !== tab.id);
          const hasRight = tabs.some((item, position) => position > index && item.id !== TASK_TAB_ID);
          // The task tab is a view of the whole directory, not a file: nothing
          // that needs a path — copying, revealing, showing on disk — applies.
          const hasPath = Boolean(tab.path);
          const badge = externalBadge(tab, strings);
          const label = labels.get(tab.id) ?? { name: tab.title, description: null };
          /**
           * Whether the path means something *inside* the task. An external tab
           * carries an absolute path to the Go installation, which the file
           * tree, the SCM view and the OS "reveal" command have no relation to.
           */
          const inTask = hasPath && tab.kind !== "external";
          // Only a working-tree diff has a row in the Source Control view; a
          // commit diff may be for a file that is not currently modified.
          const inChanges = hasPath && tab.kind === "diff";
          const surface = (
            <div
              role="tab"
              id={tabElementId(index)}
              aria-selected={active}
              aria-controls={TABPANEL_ID}
              // Read by the strip's arrow-key handler instead of a ref map: the
              // context-menu trigger composes its own ref onto this element.
              data-tab-index={index}
              // Roving tabindex — the selected tab is the strip's single stop.
              tabIndex={active ? 0 : -1}
              title={tab.path ?? tab.title}
              onClick={() => onActivate(tab.id)}
              // VS Code's "keep open": a double click on a preview tab (or on
              // any tab, which is already permanent) pins it.
              onDoubleClick={() => onPromote(tab.id)}
              // The task tab is the window's anchor and stays first, so it is
              // neither draggable nor a drop target.
              draggable={closable}
              onDragStart={(event) => {
                if (!closable) return;
                setDragId(tab.id);
                event.dataTransfer.effectAllowed = "move";
                // Firefox refuses to start a drag without payload.
                event.dataTransfer.setData("text/plain", tab.id);
              }}
              onDragEnd={endDrag}
              onDragOver={(event) => {
                if (!closable || !dragId || dragId === tab.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const rect = event.currentTarget.getBoundingClientRect();
                setDropAt({
                  id: tab.id,
                  position: event.clientX < rect.left + rect.width / 2 ? "before" : "after",
                });
              }}
              onDrop={(event) => {
                if (!dragId || dragId === tab.id) return;
                event.preventDefault();
                onMoveTab(dragId, tab.id, dropAt?.position ?? "before");
                endDrag();
              }}
              // A div does not take focus on click the way a button does, and
              // the arrow keys above need the strip to already hold focus.
              onMouseDown={(event) => event.currentTarget.focus()}
              onAuxClick={(event) => {
                if (event.button === 1 && closable) {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
              className={[
                "group relative flex h-7 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md pl-2 pr-1 text-[12px]",
                "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                // The active tab used to differ from the strip only by a 1 px
                // ring and a barely-lighter fill, which read as "nothing is
                // selected" on a light theme. A primary bar along the top edge
                // is the cue VS Code uses and needs no colour judgement.
                active
                  ? "bg-background text-foreground shadow-sm ring-1 ring-border"
                  : "text-muted-foreground/80 hover:bg-accent/60 hover:text-foreground",
                // The tab being dragged fades so the drop indicator, not the
                // ghost, is what the reader tracks.
                dragId === tab.id ? "opacity-40" : "",
              ].join(" ")}
            >
              {dropAt?.id === tab.id && (
                <span
                  className={[
                    "pointer-events-none absolute inset-y-1 w-[2px] rounded-full bg-primary",
                    dropAt.position === "before" ? "-left-1" : "-right-1",
                  ].join(" ")}
                  aria-hidden="true"
                />
              )}
              {active && (
                <span
                  className="pointer-events-none absolute inset-x-1 top-0 h-[2px] rounded-full bg-primary"
                  aria-hidden="true"
                />
              )}
              {tab.kind === "diff" ? (
                <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
              ) : tab.kind === "file" ? (
                <FileText className="size-3.5 shrink-0" aria-hidden="true" />
              ) : tab.kind === "external" ? (
                tab.external?.origin === "module" ? (
                  <Package className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
                )
              ) : (
                <FolderMark />
              )}
              {/*
                Provenance, not decoration: a jumped-to file has no row in the
                tree and no diff, so the only thing distinguishing it from the
                task's own source is this badge.
              */}
              {badge && (
                <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] leading-4 text-muted-foreground">
                  {badge}
                </span>
              )}
              {/* Italics are VS Code's only tell that a tab is a preview — the
                  one that will be replaced by the next single click. */}
              <span
                className={[
                  "min-w-0 flex-1 truncate text-left",
                  tab.preview === true ? "italic" : "",
                ].join(" ")}
              >
                {label.name}
              </span>
              {label.description && (
                // VS Code's "distinguishing part": only present for a duplicate
                // name, and deliberately quieter than the name itself.
                <span
                  className="max-w-[96px] min-w-0 shrink-0 truncate text-[10px] text-muted-foreground/70"
                  aria-hidden="true"
                >
                  {label.description}
                </span>
              )}
              {closable && (
                <button
                  type="button"
                  // Inside a tab it would otherwise become a second tab stop;
                  // VS Code keeps the close affordance out of the tab order too.
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                  className="shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 hover:bg-accent group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label={strings.close}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          );

          return (
            <ContextMenu key={tab.id}>
              <ContextMenuTrigger render={surface} />
              <ContextMenuContent>
                <ContextMenuItem disabled={!closable} onClick={() => onClose(tab.id)}>
                  <X />
                  {strings.closeCurrent}
                </ContextMenuItem>
                <ContextMenuItem disabled={!hasOthers} onClick={() => onCloseOthers(tab.id)}>
                  <ListX />
                  {strings.closeOthers}
                </ContextMenuItem>
                <ContextMenuItem disabled={!hasRight} onClick={() => onCloseRight(tab.id)}>
                  <ListEnd />
                  {strings.closeRight}
                </ContextMenuItem>
                <ContextMenuItem disabled={tabs.length <= 1} onClick={onCloseAll}>
                  <XCircle />
                  {strings.closeAll}
                </ContextMenuItem>
                <ContextMenuItem disabled={tabs.length <= 1} onClick={onCloseUnpinned}>
                  <XCircle />
                  {strings.closeUnmodified}
                  <ContextMenuShortcut>{strings.shortcutCloseUnmodified}</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem disabled={tab.preview !== true} onClick={() => onPromote(tab.id)}>
                  <Pin />
                  {strings.pinTab}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={!hasPath} onClick={() => onCopyPath(tab)}>
                  <Copy />
                  {strings.copyPath}
                  <ContextMenuShortcut>{strings.shortcutCopyPath}</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem disabled={!inTask} onClick={() => onCopyRelativePath(tab)}>
                  <Copy />
                  {strings.copyRelativePath}
                </ContextMenuItem>
                <ContextMenuSeparator />
                {/*
                 * The two "reveal" entries are what the reader reaches for after
                 * opening a file from a search hit or a diff: the tab tells them
                 * what is open, not where it is.
                 */}
                <ContextMenuItem disabled={!inTask} onClick={() => onRevealInFiles(tab)}>
                  <LocateFixed />
                  {strings.revealInFiles}
                </ContextMenuItem>
                <ContextMenuItem disabled={!inChanges} onClick={() => onRevealInSourceControl(tab)}>
                  <GitBranch />
                  {strings.revealInSourceControl}
                </ContextMenuItem>
                <ContextMenuItem disabled={!inTask} onClick={() => onShowInFolder(tab)}>
                  <ExternalLink />
                  {strings.showInFolder}
                  <ContextMenuShortcut>{strings.shortcutShowInFolder}</ContextMenuShortcut>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
      {/*
        VS Code's "Open Editors". The strip wraps instead of scrolling (see the
        note above), so nothing is ever hidden — but a 20-tab strip is a place
        where finding a file by eye is hopeless, and VS Code's own answer to that
        is this list, not the scroll arrows that wrap made unnecessary.
      */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className="mt-0.5 shrink-0 rounded-sm p-1 text-muted-foreground hover:bg-accent"
              aria-label={strings.openEditors}
              title={strings.openEditors}
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
            />
          }
        >
          <ChevronsUpDown className="size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-80 w-72">
          <DropdownMenuLabel>{strings.openEditors}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {tabs.map((tab) => {
            const label = labels.get(tab.id) ?? { name: tab.title, description: null };
            return (
              <DropdownMenuItem key={tab.id} onClick={() => onActivate(tab.id)}>
                <span
                  className={[
                    "min-w-0 flex-1 truncate",
                    tab.id === activeId ? "font-medium text-foreground" : "",
                    tab.preview === true ? "italic" : "",
                  ].join(" ")}
                >
                  {label.name}
                </span>
                {label.description && (
                  <span className="shrink-0 text-[10px] text-muted-foreground/70">{label.description}</span>
                )}
                {tab.preview === true && (
                  <span className="shrink-0 text-[10px] text-muted-foreground/70">{strings.previewTab}</span>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        onClick={onRefresh}
        className="mt-0.5 shrink-0 rounded-sm p-1 text-muted-foreground hover:bg-accent"
        aria-label={strings.refresh}
        title={strings.refresh}
        style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      >
        <RefreshCw className="size-3.5" aria-hidden="true" />
      </button>
    </header>
  );
}

function FolderMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-foreground/15 text-[9px] font-semibold leading-none"
    >
      T
    </span>
  );
}

function ExplorerRail({
  panel,
  onChange,
  problemTotal,
  strings,
}: {
  panel: PanelMode;
  onChange: (panel: PanelMode) => void;
  problemTotal: number;
  strings: ExplorerStrings;
}) {
  return (
    <nav className="flex w-14 shrink-0 flex-col items-center pt-2">
      <RailButton
        active={panel === "files"}
        label={strings.files}
        onClick={() => onChange("files")}
      >
        <FileText className="size-4" aria-hidden="true" />
      </RailButton>
      <RailButton
        active={panel === "search"}
        label={strings.search}
        onClick={() => onChange("search")}
      >
        <Search className="size-4" aria-hidden="true" />
      </RailButton>
      <RailButton
        active={panel === "changes"}
        label={strings.git}
        onClick={() => onChange("changes")}
      >
        <GitBranch className="size-4" aria-hidden="true" />
      </RailButton>
      <RailButton
        active={panel === "problems"}
        label={strings.problems}
        onClick={() => onChange("problems")}
        badge={problemTotal > 0 ? problemTotal : null}
      >
        <XCircle className="size-4" aria-hidden="true" />
      </RailButton>
    </nav>
  );
}

function RailButton({
  active,
  label,
  onClick,
  badge = null,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  /** Count shown in the corner (problems). */
  badge?: number | null;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={badge === null ? label : `${label}（${badge}）`}
      aria-label={label}
      aria-pressed={active}
      className={[
        "relative flex size-9 items-center justify-center rounded-lg transition-colors",
        active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60",
      ].join(" ")}
    >
      {children}
      {badge !== null && (
        <span className="absolute -right-0.5 top-0.5 min-w-[14px] rounded-full bg-destructive px-1 text-center text-[9px] leading-[14px] tabular-nums text-destructive-foreground">
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </button>
  );
}

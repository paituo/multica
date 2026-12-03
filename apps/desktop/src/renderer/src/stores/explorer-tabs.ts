import { create } from "zustand";
import type { ExplorerExternalOrigin } from "../../../shared/explorer-api";

/**
 * Tab state for one explorer window.
 *
 * Kept out of `tab-store.ts` on purpose: that store is keyed by workspace slug
 * and every main window shares the single `multica_tabs` key with whole-group
 * overwrite semantics (`tab-store-storage.ts:68-73`). Reusing it here would let
 * an explorer window clobber the main window's tab list.
 */

/**
 * `commit` is a diff between a file at one commit and the same file at its
 * parent — what the timeline opens when a revision is clicked. It is a separate
 * kind because the two sides come from git objects, not from the working tree.
 *
 * `external` is a file outside the task directory — the standard library or a
 * module — opened by a symbol jump. It is a separate kind rather than a `file`
 * with a flag because none of the file commands apply to it: no path relative
 * to the root, no diff, no row in the file tree, nothing to show in the OS file
 * manager under the task's name.
 */
export type ExplorerTabKind = "task" | "file" | "diff" | "commit" | "external";

export type ExplorerTab = {
  id: string;
  kind: ExplorerTabKind;
  title: string;
  /**
   * Relative path inside the target root; absent for the task tab. A `commit`
   * tab encodes `<path>\u0000<rev>`, the same NUL convention `diff` uses for its
   * base commit. An `external` tab stores the absolute path here: that is the
   * key the external channel takes back.
   */
  path?: string;
  /**
   * Where an `external` tab's file came from — what the `[标准库]` / `[依赖]`
   * badge is drawn from. Absent on every other kind.
   */
  external?: { origin: ExplorerExternalOrigin };
  /**
   * Repository the path belongs to (`ExplorerRepoEntry.id`), because a task
   * directory can hold several checkouts and the same relative path may exist
   * in more than one. Absent — and read as the target root — for the task tab
   * and for tabs restored from before repositories were listed.
   */
  repoId?: string | null;
  /**
   * Where to put the caret when the tab is (re)opened, 1-based.
   *
   * A file is one tab no matter how many hits point at it, so opening a second
   * search result in the same file updates these instead of creating a tab: the
   * identity is the path, the position is a transient cursor.
   */
  line?: number;
  column?: number;
};

export const TASK_TAB_ID = "task";

export function explorerTabId(
  kind: "file" | "diff" | "commit" | "external",
  path: string,
  repoId: string | null = null,
): string {
  // The repository is part of the identity: two checkouts under one task
  // directory both have a `src/main.ts`, and they are not the same tab.
  return `${kind}:${repoId ?? ""}:${path}`;
}

type ExplorerTabsState = {
  tabs: ExplorerTab[];
  activeId: string;
  open: (tab: ExplorerTab) => void;
  close: (id: string) => void;
  /** Closes every tab except the task anchor and the one named here. */
  closeOtherTabs: (id: string) => void;
  /** Closes the tabs positioned after `id`; the task anchor always survives. */
  closeTabsToRight: (id: string) => void;
  /** Closes every tab but the task anchor, which becomes active again. */
  closeAll: () => void;
  activate: (id: string) => void;
  reset: (tabs: ExplorerTab[], activeId: string) => void;
};

export const useExplorerTabs = create<ExplorerTabsState>((set) => ({
  tabs: [],
  activeId: TASK_TAB_ID,
  open: (tab) =>
    set((state) => {
      const existing = state.tabs.find((item) => item.id === tab.id);
      if (existing) {
        // Opening a hit in a file that is already open only moves the caret.
        // `tab.line !== undefined` is what distinguishes "jump here" from the
        // plain "open this file" that must not reset a reader's scroll.
        if (tab.line === undefined) return { activeId: tab.id };
        return {
          activeId: tab.id,
          tabs: state.tabs.map((item) =>
            item.id === tab.id ? { ...item, line: tab.line, column: tab.column } : item,
          ),
        };
      }
      return { tabs: [...state.tabs, tab], activeId: tab.id };
    }),
  close: (id) =>
    set((state) => {
      // The task tab is the window's anchor and cannot be closed.
      if (id === TASK_TAB_ID) return state;
      const index = state.tabs.findIndex((item) => item.id === id);
      if (index < 0) return state;
      if (state.tabs.length === 1) return state;
      const tabs = state.tabs.filter((item) => item.id !== id);
      // Closing the active tab falls back to the one on its left (nearest
      // neighbour), matching the main window's behaviour.
      const fallback = tabs[Math.max(0, index - 1)] ?? tabs[0];
      const activeId = state.activeId === id ? (fallback?.id ?? TASK_TAB_ID) : state.activeId;
      return { tabs, activeId };
    }),
  activate: (id) => set({ activeId: id }),
  closeOtherTabs: (id) =>
    set((state) => {
      const tabs = state.tabs.filter((item) => item.id === TASK_TAB_ID || item.id === id);
      const kept = tabs.some((item) => item.id === state.activeId)
        ? state.activeId
        : tabs.some((item) => item.id === id)
          ? id
          : TASK_TAB_ID;
      return { tabs, activeId: kept };
    }),
  closeTabsToRight: (id) =>
    set((state) => {
      const index = state.tabs.findIndex((item) => item.id === id);
      if (index < 0) return state;
      // The task tab is index 0, so it is never to the right of anything and
      // never needs a special case here.
      const tabs = state.tabs.filter((_, position) => position <= index);
      if (tabs.length === state.tabs.length) return state;
      const activeId = tabs.some((item) => item.id === state.activeId)
        ? state.activeId
        : tabs[tabs.length - 1]?.id ?? TASK_TAB_ID;
      return { tabs, activeId };
    }),
  closeAll: () =>
    set((state) => {
      const tabs = state.tabs.filter((item) => item.id === TASK_TAB_ID);
      // `reset` guarantees the anchor exists; the fallback keeps a store that was
      // driven directly in a test from ending up with no tab at all.
      return { tabs, activeId: tabs[0]?.id ?? TASK_TAB_ID };
    }),
  reset: (tabs, activeId) => set({ tabs, activeId }),
}));

// --- persistence ----------------------------------------------------------

type PersistedTabs = { tabs: ExplorerTab[]; activeId: string };

function storageKey(issueId: string): string {
  return `multica_explorer_tabs:${issueId}`;
}

function isTab(value: unknown): value is ExplorerTab {
  if (!value || typeof value !== "object") return false;
  const tab = value as Record<string, unknown>;
  if (typeof tab.id !== "string" || typeof tab.title !== "string") return false;
  if (
    tab.kind !== "task" &&
    tab.kind !== "file" &&
    tab.kind !== "diff" &&
    tab.kind !== "commit" &&
    tab.kind !== "external"
  ) {
    return false;
  }
  if (tab.kind !== "task" && typeof tab.path !== "string") return false;
  if (tab.kind === "external") {
    // Restoring an external tab without its origin would render a tab that
    // cannot say where it came from; drop it instead of guessing.
    const origin = (tab.external as { origin?: unknown } | undefined)?.origin;
    if (origin !== "worktree" && origin !== "stdlib" && origin !== "module") return false;
  }
  if (tab.repoId !== undefined && tab.repoId !== null && typeof tab.repoId !== "string") return false;
  if (tab.line !== undefined && typeof tab.line !== "number") return false;
  if (tab.column !== undefined && typeof tab.column !== "number") return false;
  return true;
}

export function loadExplorerTabs(issueId: string): PersistedTabs | null {
  try {
    const raw = window.localStorage.getItem(storageKey(issueId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs = parsed.tabs.filter(isTab);
    if (tabs.length === 0) return null;
    // The task tab must always exist and must stay first.
    const withoutTask = tabs.filter((tab) => tab.id !== TASK_TAB_ID);
    const taskTab = tabs.find((tab) => tab.id === TASK_TAB_ID);
    const ordered = taskTab ? [taskTab, ...withoutTask] : withoutTask;
    const activeId =
      typeof parsed.activeId === "string" && ordered.some((tab) => tab.id === parsed.activeId)
        ? parsed.activeId
        : TASK_TAB_ID;
    return { tabs: ordered, activeId };
  } catch {
    return null;
  }
}

export function saveExplorerTabs(issueId: string, tabs: ExplorerTab[], activeId: string): void {
  try {
    window.localStorage.setItem(storageKey(issueId), JSON.stringify({ tabs, activeId }));
  } catch {
    // Storage full or unavailable — tab restoration is a convenience, not a
    // correctness requirement.
  }
}

import type { ExplorerSearchFile } from "../../../../shared/explorer-api";

/**
 * Presentation helpers for the search results: ordering, elapsed time, scope.
 *
 * Kept out of the panel because all three are decisions with edge cases (ties,
 * sub-second durations, an empty selection) that are worth testing without
 * mounting a React tree and mocking four IPC calls.
 */

/**
 * How the result list is ordered.
 *
 * `path` is what both backends return, so it is the default and the one that
 * needs no extra work. `matches` answers the question a reader actually asks
 * after a broad search — "which file is *about* this?" — and it cannot be done
 * server-side without buffering the whole result, so it is applied here, on the
 * merged multi-repository list.
 */
export type SearchSortMode = "path" | "matches";

export const SEARCH_SORT_MODES: readonly SearchSortMode[] = ["path", "matches"];

export function isSearchSortMode(value: unknown): value is SearchSortMode {
  return value === "path" || value === "matches";
}

/** The next mode in the toolbar's cycle. */
export function nextSearchSortMode(mode: SearchSortMode): SearchSortMode {
  return mode === "path" ? "matches" : "path";
}

/**
 * A sorted copy — never in place.
 *
 * Sorting in place would mutate the array the result state holds, and React
 * would then be comparing an array against itself; the copy also keeps the
 * backend's own order available for a reset without a second search.
 *
 * Ties break on path so the list is stable: two files with the same match count
 * must not swap places between renders.
 */
export function sortSearchFiles(
  files: readonly ExplorerSearchFile[],
  mode: SearchSortMode,
): ExplorerSearchFile[] {
  const copy = [...files];
  if (mode === "matches") {
    copy.sort((left, right) => {
      if (right.totalMatches !== left.totalMatches) return right.totalMatches - left.totalMatches;
      return left.path.localeCompare(right.path);
    });
    return copy;
  }
  copy.sort((left, right) => left.path.localeCompare(right.path));
  return copy;
}

/**
 * Fill `{name}` placeholders in a translated string.
 *
 * The dictionary is a plain object of strings, and a few of them carry counts
 * (`"已扫描 {files} 个文件 · {ms} ms"`). Substituting here rather than building
 * the sentence in the component keeps word order where the translator put it —
 * concatenating `files + " 个文件"` in JSX would hard-code Chinese grammar.
 *
 * An unknown placeholder is left as-is on purpose: a visible `{oops}` is easier
 * to report than a silently empty gap.
 */
export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match,
  );
}

/**
 * Elapsed time, at the precision that is actually useful.
 *
 * A search that finishes in 40 ms should say `40 ms`, not `0.0 s`; one that
 * takes 12.4 s should say `12.4 s`, not `12403 ms`. The boundary is one second.
 */
export function formatElapsed(ms: number): string {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (value < 1_000) return `${Math.round(value)} ms`;
  return `${(value / 1_000).toFixed(1)} s`;
}

/**
 * What a search is restricted to.
 *
 * `workspace` is the whole repository. `selection` is the file the reader is
 * looking at — VS Code calls this "search only in selection"; here the selected
 * item is the active file, because that is what this window knows how to name
 * without a multi-select tree.
 */
export type SearchScope = "workspace" | "selection";

/** The paths a search should be limited to, or undefined for the whole repo. */
export function scopedFiles(
  scope: SearchScope,
  repoId: string,
  selection: { repoId: string; path: string } | null,
): string[] | undefined {
  if (scope !== "selection") return undefined;
  if (!selection || selection.repoId !== repoId) return undefined;
  return [selection.path];
}

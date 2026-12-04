/**
 * File-tree ordering.
 *
 * VS Code's explorer sorts by name, type or modified time, with directories
 * first. Two of those are available here.
 *
 * **Modified time is not implemented, and that is a data problem, not an
 * oversight.** The tree is built from `listFiles`, which returns paths out of
 * `git ls-files`; mtimes are not part of that answer, and getting them means
 * one `stat` per path — 20 000 of them on a real monorepo, i.e. seconds of
 * blocking on every tree open and every refresh. A `modified` mode that is
 * either wrong or slow is worse than not offering it, so the switch has two
 * states and this comment says why.
 *
 * "Type" here means the file extension, then the name — which is what makes
 * `a.ts, b.ts, a.go` group sensibly instead of interleaving.
 */
export type FileSortMode = "name" | "type";

export const FILE_SORT_MODES: readonly FileSortMode[] = ["name", "type"];

export function isFileSortMode(value: unknown): value is FileSortMode {
  return value === "name" || value === "type";
}

export function nextFileSortMode(mode: FileSortMode): FileSortMode {
  return mode === "name" ? "type" : "name";
}

/** A tree row, reduced to the three fields ordering looks at. */
export type SortableNode = { name: string; dir: boolean };

/**
 * The comparator for one mode.
 *
 * Directories always come first, in both modes: a tree whose folders were
 * scattered among its files is unusable regardless of what the other key says.
 */
export function compareNodes(
  mode: FileSortMode,
): (left: SortableNode, right: SortableNode) => number {
  return (left, right) => {
    if (left.dir !== right.dir) return left.dir ? -1 : 1;
    if (mode === "type") {
      const leftType = extensionOf(left.name);
      const rightType = extensionOf(right.name);
      if (leftType !== rightType) {
        // Extensionless names first, as VS Code does: `Makefile` above `a.ts`.
        if (leftType === "") return -1;
        if (rightType === "") return 1;
        return leftType.localeCompare(rightType);
      }
    }
    return left.name.localeCompare(right.name);
  };
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/**
 * Where the choice is remembered.
 *
 * VS Code keeps `explorer.sortOrder` in settings, i.e. per user and per
 * workspace. There is no settings surface for the explorer yet, so this follows
 * the search history and the sidebar width: one localStorage key, read once on
 * mount, written when the reader changes it. Unlike expansion state it *is*
 * persisted — a sort order is a preference, not a scroll position.
 */
export const FILE_SORT_STORAGE_KEY = "multica_explorer_file_sort";

export function readFileSortMode(): FileSortMode {
  try {
    const raw = window.localStorage.getItem(FILE_SORT_STORAGE_KEY);
    return isFileSortMode(raw) ? raw : "name";
  } catch {
    // Private mode or a locked-down webview: fall back to the default rather
    // than failing to render a tree.
    return "name";
  }
}

export function writeFileSortMode(mode: FileSortMode): void {
  try {
    window.localStorage.setItem(FILE_SORT_STORAGE_KEY, mode);
  } catch {
    // See above — a preference that cannot be stored is not an error the reader
    // can act on.
  }
}

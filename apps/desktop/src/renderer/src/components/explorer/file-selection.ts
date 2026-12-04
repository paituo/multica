/**
 * Multi-row selection for the file tree.
 *
 * Three gestures, exactly as VS Code's explorer: a plain click selects one row
 * and *also* acts on it (opens the file, toggles the folder); Ctrl/Cmd-click
 * adds or removes one row without acting; Shift-click selects the range between
 * the last clicked row and this one.
 *
 * All three are pure functions over a `Set`, so the ordering rules — which are
 * where range selection actually goes wrong — are unit-testable without a DOM.
 * The *order* of rows is passed in by the caller, because "between these two
 * rows" only means something in display order, and display order lives in the
 * rendered tree (a collapsed folder contributes nothing).
 */

/** The row set after a Ctrl/Cmd-click on `path`. */
export function toggleSelected(selection: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(selection);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}

/**
 * The inclusive range between two rows, in the caller's display order.
 *
 * Both endpoints are inclusive because that is what Shift-click means: the
 * anchor stays selected and everything up to and including the clicked row
 * joins it. The result *replaces* the previous selection rather than merging
 * with it: the anchor does not move during a Shift-click, so dragging the range
 * back and forth has to shrink as well as grow.
 *
 * If either endpoint is not in `order` (it was filtered away, or its folder was
 * collapsed between the two clicks) the range degrades to the clicked row: a
 * guess at a range the reader cannot see would select files they never looked
 * at.
 */
export function rangeSelected(
  order: readonly string[],
  from: string,
  to: string,
): Set<string> {
  const start = order.indexOf(from);
  const end = order.indexOf(to);
  if (start < 0 || end < 0) return new Set(to ? [to] : []);
  const [low, high] = start <= end ? [start, end] : [end, start];
  return new Set(order.slice(low, high + 1));
}

/**
 * The selection in display order.
 *
 * A copy of N paths is read afterwards, so the order of the output is the order
 * the reader sees — not insertion order, and not `Set` iteration order. Paths
 * no longer on screen are dropped: they were selected, then filtered or folded
 * away, and including them would put a name in the clipboard that is not in the
 * tree.
 */
export function orderedSelection(
  order: readonly string[],
  selection: ReadonlySet<string>,
): string[] {
  return order.filter((path) => selection.has(path));
}

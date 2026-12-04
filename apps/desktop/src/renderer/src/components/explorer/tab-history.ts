/**
 * Editor history for the tab strip: `Alt+←` / `Alt+→` and `Ctrl+Tab`.
 *
 * Two different orders, which is why this is not one list:
 *
 * - **History** is chronological and positional. Going back twice then opening
 *   a new tab must *truncate* the forward branch, exactly like a browser.
 * - **MRU** is "most recently used first" and knows nothing about forward or
 *   back; `Ctrl+Tab` walks it, and every activation pushes its tab to the front.
 *
 * Kept pure and free of React so the ordering rules can be tested without a
 * window — the failure mode here is subtle (a stale entry that reopens a closed
 * tab) and invisible in a screenshot.
 */

export type History = {
  /** Visited tab ids, oldest first. */
  entries: string[];
  /** Position in `entries`; `-1` means "nothing visited yet". */
  index: number;
};

/**
 * How many steps are remembered. VS Code's limit is effectively the session;
 * a bounded list is what keeps a long afternoon from turning `Alt+←` into a
 * random walk.
 */
export const HISTORY_LIMIT = 50;

/** Records a visit. Re-visiting the current entry is a no-op, not an append. */
export function pushHistory(history: History, id: string): History {
  if (history.entries[history.index] === id) return history;
  // A new visit invalidates the forward branch: "forward" must not teleport to
  // a tab the reader reached through a path that no longer follows from here.
  const kept = history.entries.slice(0, history.index + 1);
  kept.push(id);
  const overflow = Math.max(0, kept.length - HISTORY_LIMIT);
  const entries = overflow > 0 ? kept.slice(overflow) : kept;
  return { entries, index: entries.length - 1 };
}

/**
 * Walks `delta` steps through the history, skipping ids that are no longer
 * open (a closed tab must not be resurrected by `Alt+←` — the reader closed it
 * on purpose) and ids that duplicate a neighbour, which happens when the same
 * tab is re-entered from two places.
 *
 * Returns the state unchanged and `id: null` when there is nowhere to go, so the
 * caller can leave the keyboard shortcut unhandled instead of "navigating" to
 * the tab already on screen.
 */
export function navigateHistory(
  history: History,
  delta: 1 | -1,
  isOpen: (id: string) => boolean,
): { history: History; id: string | null } {
  let index = history.index;
  for (;;) {
    index += delta;
    if (index < 0 || index >= history.entries.length) {
      return { history, id: null };
    }
    const candidate = history.entries[index];
    if (candidate !== undefined && isOpen(candidate)) return { history: { ...history, index }, id: candidate };
  }
}

/** Most-recently-used order, front first. */
export function pushMru(order: string[], id: string): string[] {
  const rest = order.filter((item) => item !== id);
  return [id, ...rest];
}

/**
 * The next tab in MRU order after `current`.
 *
 * `Ctrl+Tab` in VS Code cycles by recency rather than by position, so from the
 * active tab it means "the tab I was on before this one" — the second entry of
 * the list, not the second tab of the strip.
 */
export function nextMru(order: string[], current: string, isOpen: (id: string) => boolean): string | null {
  const usable = order.filter(isOpen);
  if (usable.length < 2) return null;
  const index = usable.indexOf(current);
  if (index < 0) return usable[0] ?? null;
  return usable[(index + 1) % usable.length] ?? null;
}

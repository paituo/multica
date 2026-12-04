/**
 * Recently used search terms.
 *
 * VS Code remembers them per workspace and offers them when the box is focused
 * with nothing typed. This window keeps one list across tasks, like its other
 * view preferences: the same handful of terms (`TODO`, `panic(`, a symbol name)
 * is what a reader searches for in every checkout.
 *
 * Terms are deduplicated **case-insensitively but stored as typed** — searching
 * `Panic` and then `panic` is one entry in the list, and the newer spelling
 * wins, because that is the one the reader last meant.
 */
export const SEARCH_HISTORY_LIMIT = 10;

const STORAGE_KEY = "multica_explorer_search_history";

/**
 * Put `term` at the front of the list.
 *
 * Called on an actual search (not on every keystroke — the panel debounces, so
 * it records the term it actually sent). A term that is already present moves
 * to the front rather than being added twice.
 */
export function pushSearchHistory(
  list: readonly string[],
  term: string,
  limit = SEARCH_HISTORY_LIMIT,
): string[] {
  const value = term.trim();
  if (value.length === 0) return [...list];
  const lower = value.toLowerCase();
  const rest = list.filter((item) => item.trim().toLowerCase() !== lower);
  return [value, ...rest].slice(0, Math.max(1, limit));
}

/**
 * Move the highlight through the suggestion list.
 *
 * `-1` means "not browsing" — the box holds whatever the reader typed. Arrow up
 * from there starts at the newest entry; stepping down past the last one goes
 * back to `-1` instead of wrapping, so a reader who overshoots gets their own
 * text back rather than the oldest term.
 */
export function stepHistoryIndex(index: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (index < 0) return delta < 0 ? 0 : -1;
  const next = index + delta;
  if (next < 0) return 0;
  if (next >= length) return -1;
  return next;
}

export function readSearchHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, SEARCH_HISTORY_LIMIT);
  } catch {
    // A corrupt list is a convenience lost, not a failure.
    return [];
  }
}

export function writeSearchHistory(list: readonly string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, SEARCH_HISTORY_LIMIT)));
  } catch {
    // Same reasoning as the read side.
  }
}

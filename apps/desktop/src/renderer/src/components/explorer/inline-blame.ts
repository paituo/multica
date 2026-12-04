import type { ExplorerBlameLine } from "../../../../shared/explorer-api";
import { relativeTime } from "./relative-time";

/**
 * The inline blame annotation: "Ada · 3 days ago · sort the entries".
 *
 * Kept as pure functions because the two things that go wrong here are both
 * formatting decisions, not editor plumbing: a summary long enough to push the
 * annotation past the window (a 200-character commit subject is normal in a
 * monorepo), and a commit whose author time git did not report.
 *
 * VS Code itself has no inline blame; this follows GitLens, which puts the
 * annotation after the line rather than in a gutter — a gutter column would
 * cost horizontal space on every row of every file, including the 99 % of files
 * where the annotation is switched off.
 */

/** Summary budget, in characters, before the annotation is elided. */
export const BLAME_SUMMARY_MAX = 48;

/**
 * A commit summary short enough to sit at the end of a line.
 *
 * Truncated rather than clamped by CSS: an annotation is not a fixed-width box,
 * so `text-overflow` has nothing to work with — the line simply gets longer.
 * The full subject is still in the hover.
 */
export function blameSummary(summary: string, max = BLAME_SUMMARY_MAX): string {
  const text = summary.trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * The one-line annotation.
 *
 * A missing author or date collapses rather than printing an empty segment:
 * `" · · fix"` would read as a bug in the feature instead of a gap in the
 * repository's metadata.
 */
export function formatBlameLine(
  line: ExplorerBlameLine,
  locale?: string,
  now: number = Date.now(),
): string {
  const parts = [
    line.author.trim(),
    relativeTime(line.date, locale, now),
    blameSummary(line.summary),
  ].filter((part) => part.length > 0);
  return parts.join(" · ");
}

/**
 * The hover: the commit's identity, spelled out.
 *
 * The annotation is deliberately short, so the hash, the absolute date and the
 * full subject live here — that is the difference between "who touched this
 * line" and "which commit do I open".
 */
export function blameHover(line: ExplorerBlameLine, locale?: string): string {
  // `Date.parse` first: `new Date("junk").toLocaleString()` answers "Invalid
  // Date", which would be the first thing the reader saw on hover.
  const at = Date.parse(line.date);
  const when = Number.isFinite(at) ? new Date(at).toLocaleString(locale) : "";
  const head = [line.author.trim(), when].filter(Boolean).join(", ");
  return [head, line.summary.trim(), line.hash].filter(Boolean).join("\n");
}

/**
 * Annotations that still point at a line.
 *
 * The document is refreshed in place, and a refresh can shrink it (an edit, a
 * checkout, a revert). A decoration past the last line is not an error Monaco
 * reports — it silently does nothing — so the stale entries are dropped here
 * where the mismatch is visible, instead of leaving the reader with a blank
 * stretch they cannot explain.
 */
export function linesWithin(
  lines: readonly ExplorerBlameLine[],
  lineCount: number,
): ExplorerBlameLine[] {
  return lines.filter((line) => line.line >= 1 && line.line <= lineCount);
}

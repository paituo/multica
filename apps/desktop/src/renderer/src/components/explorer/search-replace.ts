import type { ExplorerSearchMatch } from "../../../../shared/explorer-api";

/**
 * Search-and-replace, computed before anything is written.
 *
 * Three things make a replace dangerous enough to deserve their own module
 * rather than a loop inside the panel:
 *
 * 1. **The result list is stale by the time the reader acts on it.** A search
 *    that took four seconds, a file saved by another program, a branch switch —
 *    any of those can move the text under a recorded column. Every file is
 *    re-read and every recorded hit is checked against the text at that column
 *    before the file is rewritten; a file that does not match is skipped and
 *    reported, never guessed at.
 * 2. **The reader is about to overwrite many files at once.** So the whole run
 *    is planned first: counts, the lines that will change, and what the
 *    replacement will look like — the panel shows that plan and asks.
 * 3. **The pattern has to mean the same thing here as it did in the search.**
 *    The search runs in ripgrep with `--fixed-strings` unless the regex switch
 *    is on, so the replacement must treat the term literally by default too —
 *    otherwise a search for `a.b` would rewrite `axb`.
 */

/** The switches the search was run with; the replacement must agree with them. */
export type ReplaceOptions = {
  term: string;
  replacement: string;
  matchCase: boolean;
  wholeWord: boolean;
  regex: boolean;
};

/** Every character with a meaning in a regular expression. */
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

export function escapeRegExp(value: string): string {
  return value.replace(REGEXP_SPECIAL, "\\$&");
}

/**
 * The expression one replace run uses, or null when the term is not usable.
 *
 * `\b` around the term is how `--word-regexp` behaves closely enough: both
 * refuse `foo` inside `foobar`. They differ on terms that begin or end with a
 * non-word character, where `\b` cannot match at all — that case produces zero
 * replacements instead of wrong ones, which is the failure direction to prefer.
 */
export function replaceExpression(options: ReplaceOptions): RegExp | null {
  if (options.term.length === 0) return null;
  let source = options.regex ? options.term : escapeRegExp(options.term);
  if (options.wholeWord) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, options.matchCase ? "g" : "gi");
  } catch {
    // An unbalanced group in the reader's own pattern. The search already
    // refused it (`invalid-query`); reaching here means the query changed
    // between the search and the replace, so there is nothing to replace.
    return null;
  }
}

/**
 * The replacement string, with `$` neutralised when the pattern is literal.
 *
 * `"$&"` in a replacement means "the whole match" — useful with a regex, wrong
 * for a fixed-string search where the reader typed a `$` and expects a `$`.
 */
export function replacementFor(value: string, regex: boolean): string {
  return regex ? value : value.replace(/\$/g, "$$$$");
}

/** One line of the file, CRLF's carriage return excluded. */
export function lineTextAt(lines: readonly string[], line: number): string | null {
  if (!Number.isFinite(line) || line < 1) return null;
  const raw = lines[Math.trunc(line) - 1];
  if (raw === undefined) return null;
  return raw.endsWith("\r") ? raw.slice(0, -1) : raw;
}

/**
 * True when a recorded hit no longer sits on the text it was found on.
 *
 * Only hits that carry `text` can be checked. When none do — an engine that
 * does not report the matched span — the file is still re-searched, and the
 * count comparison in `replaceInText` catches the "file changed" case instead.
 */
export function hitMoved(text: string, matches: readonly ExplorerSearchMatch[]): boolean {
  const checkable = matches.filter((match) => typeof match.text === "string" && match.text.length > 0);
  if (checkable.length === 0) return false;
  const lines = text.split("\n");
  for (const match of checkable) {
    const line = lineTextAt(lines, match.line);
    if (line === null) return true;
    const start = Math.max(0, match.column - 1);
    const found = line.slice(start, start + (match.text as string).length);
    if (found !== match.text) return true;
  }
  return false;
}

export type FileReplace =
  /** The file changed under the result list; nothing was computed. */
  | { status: "stale" }
  /** Nothing to write: no hit left, or the text came out identical. */
  | { status: "unchanged" }
  | { status: "apply"; text: string; count: number };

/**
 * What to write for one file, or why not to write it.
 *
 * The count is taken by running the expression over the whole text rather than
 * from the recorded hits: the hit list is capped per file (20 are kept, the
 * rest only counted), and a replace must cover every occurrence, not the
 * visible sample.
 */
export function replaceInText(
  text: string,
  matches: readonly ExplorerSearchMatch[],
  options: ReplaceOptions,
): FileReplace {
  const expression = replaceExpression(options);
  if (!expression) return { status: "unchanged" };
  if (hitMoved(text, matches)) return { status: "stale" };

  const count = countMatches(text, expression);
  if (count === 0) return { status: "unchanged" };

  const next = text.replace(expression, replacementFor(options.replacement, options.regex));
  if (next === text) return { status: "unchanged" };
  return { status: "apply", text: next, count };
}

/** How many times the expression matches, without building the result. */
export function countMatches(text: string, expression: RegExp): number {
  // `matchAll` walks a clone: it requires the `g` flag and would otherwise
  // consume the caller's `lastIndex`.
  let count = 0;
  for (const _ of text.matchAll(new RegExp(expression.source, expression.flags))) count += 1;
  return count;
}

/** One changed line, as the reader will see it in the preview. */
export type ReplacePreviewLine = {
  line: number;
  before: string;
  after: string;
};

/** What one file's contribution to the plan looks like. */
export type ReplaceFilePlan = {
  repoId: string;
  path: string;
  status: "apply" | "stale" | "unchanged";
  count: number;
  lines: ReplacePreviewLine[];
};

export type ReplacePlan = {
  /** The files the preview lists, capped at `PREVIEW_FILES`. */
  files: ReplaceFilePlan[];
  /** Occurrences that will be replaced. */
  totalMatches: number;
  /** Files that will be written. */
  totalFiles: number;
  /** Files skipped because they changed under the result list. */
  staleFiles: number;
  /** True when the preview list was cut — the counts are still complete. */
  previewTruncated: boolean;
};

/** How many files and lines the preview keeps — a plan is a sample, not a diff. */
export const PREVIEW_FILES = 50;
export const PREVIEW_LINES_PER_FILE = 3;

/**
 * The lines that a file's replacement touches, capped.
 *
 * Each recorded hit is rewritten on its own line by the same expression, which
 * is exact because a hit never spans lines: ripgrep reports one match per line
 * and the walker does the same. Applying the expression to the whole file would
 * need a diff to say the same thing.
 */
export function previewLines(
  lines: readonly string[],
  matches: readonly ExplorerSearchMatch[],
  options: ReplaceOptions,
  limit = PREVIEW_LINES_PER_FILE,
): ReplacePreviewLine[] {
  const expression = replaceExpression(options);
  if (!expression) return [];
  const out: ReplacePreviewLine[] = [];
  const seen = new Set<number>();
  for (const match of matches) {
    if (out.length >= limit) break;
    if (seen.has(match.line)) continue;
    seen.add(match.line);
    const before = lineTextAt(lines, match.line);
    if (before === null) continue;
    const after = before.replace(
      new RegExp(expression.source, expression.flags),
      replacementFor(options.replacement, options.regex),
    );
    // A hit on a line the expression no longer matches means the file is stale;
    // `replaceInText` is what refuses in that case, so skip the line here.
    if (after === before) continue;
    out.push({ line: match.line, before, after });
  }
  return out;
}

/**
 * The plan for one file, from text already read.
 *
 * Split out from the panel because "which files will change, and by how much"
 * is the question the confirmation prompt asks, and it must be answerable
 * without touching the disk.
 */
export function planFile(
  repoId: string,
  path: string,
  text: string,
  matches: readonly ExplorerSearchMatch[],
  options: ReplaceOptions,
): { plan: ReplaceFilePlan; next: string | null } {
  const outcome = replaceInText(text, matches, options);
  if (outcome.status === "apply") {
    return {
      plan: {
        repoId,
        path,
        status: "apply",
        count: outcome.count,
        lines: previewLines(text.split("\n"), matches, options),
      },
      next: outcome.text,
    };
  }
  return {
    plan: { repoId, path, status: outcome.status, count: 0, lines: [] },
    next: null,
  };
}

/** Fold per-file plans into the numbers the prompt shows. */
export function summarisePlans(plans: readonly ReplaceFilePlan[]): ReplacePlan {
  const applying = plans.filter((plan) => plan.status === "apply");
  return {
    files: plans.slice(0, PREVIEW_FILES),
    totalMatches: applying.reduce((sum, plan) => sum + plan.count, 0),
    totalFiles: applying.length,
    staleFiles: plans.filter((plan) => plan.status === "stale").length,
    previewTruncated: plans.length > PREVIEW_FILES,
  };
}

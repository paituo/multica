/**
 * Git status letters and their colours, shared by the change list and the file
 * tree.
 *
 * VS Code paints a changed file's label with the status colour and adds the
 * letter at the row's trailing edge; both surfaces here do the same, so the
 * mapping lives in one place instead of drifting between them.
 *
 * **Conflicted is its own state, not a letter.** Porcelain reports a merge
 * conflict as one of seven two-column pairs (`UU`, `AA`, `DD`, `AU`, `UA`,
 * `DU`, `UD`), and the single letter derived from them would be `U` or `A` or
 * `D` — i.e. indistinguishable from an untracked, an added or a deleted file,
 * in green. That is how a conflicted file gets committed by accident, so a
 * conflict is checked first and rendered as `!` in red on both surfaces.
 */

/** What the file tree needs to decorate a path. */
export type FileStatusDecoration = {
  status: string | null;
  untracked: boolean;
  /** Both sides of the index are unmerged stages; see `isConflictStatus`. */
  conflicted?: boolean;
};

/**
 * Porcelain's seven conflicted pairs.
 *
 * They are checked before anything else because a conflict is not "a change on
 * some side of the index" — its two sides are unmerged stages 1/2/3, and
 * listing it as staged-or-unstaged alongside ordinary edits is what makes it
 * committable-looking.
 */
export const CONFLICT_PAIRS: ReadonlySet<string> = new Set([
  "DD",
  "AU",
  "UD",
  "UA",
  "DU",
  "AA",
  "UU",
]);

/** Whether a porcelain `XY` pair means "unmerged". Blanks are tolerated. */
export function isConflictStatus(
  indexStatus: string | null | undefined,
  worktreeStatus: string | null | undefined,
): boolean {
  return CONFLICT_PAIRS.has(`${indexStatus ?? " "}${worktreeStatus ?? " "}`);
}

/** First letter of a porcelain status, upper-cased. `null` when unknown. */
export function statusLetter(
  status: string | null | undefined,
  untracked = false,
  conflicted = false,
): string | null {
  // Checked before `untracked`: an unmerged path is never a candidate for the
  // "U means new" reading, and the conflict mark is the more urgent fact.
  if (conflicted) return "!";
  // Untracked files are `??` in porcelain; VS Code shows a single `U`.
  if (untracked) return "U";
  if (!status) return null;
  const letter = status.trim().charAt(0).toUpperCase();
  return letter ? letter : null;
}

/** Text colour for a status letter or a decorated file name. */
export function statusColorClass(
  status: string | null | undefined,
  untracked = false,
  conflicted = false,
): string {
  const letter = statusLetter(status, untracked, conflicted);
  switch (letter) {
    case "!":
      return "text-red-600 dark:text-red-400 font-semibold";
    case "A":
      // Git's "untracked" is a different thing from "added to the index", but
      // both read as new (green) in every git UI, VS Code included.
      return "text-emerald-600 dark:text-emerald-400";
    case "D":
      return "text-red-600 dark:text-red-400";
    case "M":
      return "text-amber-600 dark:text-amber-400";
    case "R":
    case "C":
      return "text-blue-600 dark:text-blue-400";
    case "U":
      return "text-emerald-600 dark:text-emerald-400";
    default:
      return "text-muted-foreground";
  }
}

/** Chip background for the change list's inline status badge. */
export function statusBadgeClass(
  status: string | null | undefined,
  untracked = false,
  conflicted = false,
): string {
  const letter = statusLetter(status, untracked, conflicted);
  switch (letter) {
    case "!":
      // Filled rather than tinted: the row has to be findable in a list of
      // thirty edits, and `!` at 10 px is a thin glyph.
      return "bg-red-500/20 text-red-700 dark:text-red-300";
    case "A":
    case "U":
      return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
    case "D":
      return "bg-red-500/15 text-red-700 dark:text-red-300";
    case "M":
      return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
    case "R":
    case "C":
      return "bg-blue-500/15 text-blue-700 dark:text-blue-300";
    default:
      return "bg-muted text-muted-foreground";
  }
}

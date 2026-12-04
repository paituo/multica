/**
 * Parsing for the "go to line" input (`Ctrl+G`).
 *
 * VS Code's widget accepts `42` as well as `42:7`, so both are accepted here;
 * everything else — an empty box, a word, a zero, a negative number — is a
 * *non*-navigation rather than an error to report, which is why the signature
 * returns `null` instead of throwing.
 *
 * The line is clamped to the document: typing 9999 into a 200-line file is a
 * common typo and landing on the last line is more useful than landing nowhere.
 * The column is not clamped — Monaco moves a caret beyond the line end to the
 * nearest legal position itself, and the model is read-only here.
 */
export type GotoLineTarget = { line: number; column: number };

export function parseGotoLine(input: string, lineCount: number): GotoLineTarget | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  // Only digits, optionally followed by `:digits`. Anything else (a symbol
  // name from a symbol search, say) is not a line number.
  const match = /^(\d+)(?:\s*:\s*(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const line = Number(match[1]);
  const column = match[2] === undefined ? 1 : Number(match[2]);
  if (!Number.isFinite(line) || line < 1) return null;
  if (!Number.isFinite(column) || column < 1) return null;
  const last = Math.max(1, lineCount);
  return { line: Math.min(line, last), column };
}

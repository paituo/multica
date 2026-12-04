import type { ExplorerDiffSide } from "../../../../shared/explorer-api";

/**
 * A diff tab's identity, encoded in one string.
 *
 * `ExplorerTab.path` is the only field a tab has for "what is on screen", and a
 * diff needs three things: the file, the commit to compare against, and which
 * side of the index it belongs to. The three are packed with NUL separators
 * because a NUL cannot appear in a path — the same trick git itself uses in
 * `-z` output.
 *
 * The trailing side field was added later, so a tab restored from an earlier
 * session carries only `path\0base`. Both shapes are accepted here; a missing
 * side reads as `worktree`, which is what those tabs were.
 */
export type DiffTarget = {
  filePath: string;
  /** Commit the left side comes from; null for a plain working-tree diff. */
  base: string | null;
  side: ExplorerDiffSide;
};

export function encodeDiffTarget(filePath: string, base: string | null, side: ExplorerDiffSide): string {
  // The base slot stays empty rather than dropped, so the two NULs are always
  // there and the parser never has to guess which field is missing.
  return `${filePath}\u0000${base ?? ""}\u0000${side}`;
}

export function parseDiffTarget(path: string): DiffTarget {
  const parts = path.split("\u0000");
  const filePath = parts[0] ?? "";
  const base = parts[1] ? parts[1] : null;
  const side: ExplorerDiffSide = parts[2] === "index" ? "index" : "worktree";
  return { filePath, base, side };
}

/**
 * The identity a diff tab is opened under.
 *
 * The side is part of it: a file staged *and* edited again has two diffs, and
 * keying both on the path alone made the second click focus the first tab
 * instead of showing the staged half.
 */
export function diffTabKey(filePath: string, side: ExplorerDiffSide): string {
  return side === "index" ? `${filePath}\u0000index` : filePath;
}

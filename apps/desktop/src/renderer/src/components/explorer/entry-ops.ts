import type { ExplorerFailureReason } from "../../../../shared/explorer-api";
import type { ExplorerStrings } from "./strings";

/**
 * The path arithmetic behind the tree's write commands.
 *
 * Kept pure and apart from the components for the same reason `file-selection`
 * is: "where does this rename land" and "may this row be dropped there" are the
 * two questions that decide whether a file gets moved somewhere the reader did
 * not mean, and both are answerable without a DOM.
 *
 * Every path here is repository-relative, POSIX-separated — the same form the
 * tree renders and every channel takes.
 */

/** The directory a path lives in; "" at the repository root. */
export function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

/** The entry's own name, without its directory. */
export function nameOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? path : path.slice(index + 1);
}

/** Where a rename inside the same directory lands. */
export function renamedPath(path: string, nextName: string): string {
  const parent = parentOf(path);
  return parent.length === 0 ? nextName : `${parent}/${nextName}`;
}

/** Join a directory and one name; "" is the repository root. */
export function joinPath(parentDir: string, name: string): string {
  return parentDir.length === 0 ? name : `${parentDir}/${name}`;
}

/** True when `candidate` is `ancestor` itself or lives under it. */
export function isSelfOrDescendant(candidate: string, ancestor: string): boolean {
  if (candidate === ancestor) return true;
  return candidate.startsWith(ancestor.endsWith("/") ? ancestor : `${ancestor}/`);
}

/**
 * Can `sourcePath` be dragged into `targetDir`?
 *
 * Three refusals, each one a way to lose data or make the tree lie:
 * - dropping into the directory it already lives in is a no-op that would
 *   flash a "moved" refresh;
 * - dropping a folder into itself, or into one of its own descendants, is a
 *   move whose destination disappears while it is being performed;
 * - an empty source is not a path.
 */
export function canDropInto(sourcePath: string, targetDir: string): boolean {
  if (sourcePath.length === 0) return false;
  if (parentOf(sourcePath) === targetDir) return false;
  return !isSelfOrDescendant(targetDir, sourcePath);
}

/**
 * The directory a drop *on* a row means.
 *
 * A folder row is its own destination — that is how you move a file into it. A
 * file row means its containing directory, which is what makes "drop next to
 * this file" work without aiming at empty space.
 */
export function dropDirectory(path: string, isDir: boolean): string {
  return isDir ? path : parentOf(path);
}

/**
 * One line for a failed write, chosen by the failure reason rather than by
 * string-matching the message the main process sent.
 *
 * The reasons are already the vocabulary of `ExplorerFailureReason`, so each
 * write command gets a sentence the reader can act on and nothing is invented
 * for reasons that cannot happen here. `fallback` is the command's own headline
 * ("Rename failed"), used for the reasons that carry no better advice.
 */
export function writeFailureText(
  strings: ExplorerStrings,
  reason: ExplorerFailureReason,
  fallback: string,
): string {
  switch (reason) {
    case "exists":
      return strings.entryExists;
    case "invalid-name":
    case "outside-root":
      return strings.entryInvalidName;
    case "not-found":
      return strings.entryParentMissing;
    case "nothing-staged":
      return strings.nothingStaged;
    default:
      return fallback;
  }
}

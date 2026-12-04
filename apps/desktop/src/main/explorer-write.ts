import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * The write half of the task explorer.
 *
 * Everything here takes an **absolute** path that `resolveInside` has already
 * cleared, and nothing here accepts a path from the renderer directly. The
 * split matters: containment is the security boundary and it lives in
 * `explorer-paths.ts`; this file is only about doing the operation correctly on
 * a path that is already known to be inside the task directory.
 *
 * Kept free of `electron` imports so it can be tested against a temp directory
 * without an app runtime.
 */

/**
 * Ceiling for one write. `readFile` will not hand the renderer more than 2 MiB
 * of text, so a replacement built from a read can never approach this; the
 * limit exists for the paths that do not come from a read (a code action whose
 * edit inserts a generated block).
 */
export const MAX_WRITE_BYTES = 8 * 1024 * 1024;

/** NTFS allows 255 UTF-16 units per segment; longer names fail with a raw errno. */
const MAX_ENTRY_NAME = 255;

/**
 * Names Windows refuses or silently rewrites.
 *
 * `CON`, `NUL`, `COM1` … are devices in every directory, and a trailing dot or
 * space is stripped by the Win32 layer — so `mkdir("a.")` "succeeds" and then
 * `a.` is not there. Both cases get rejected up front with a reason the reader
 * can act on, instead of an errno or, worse, a file under a different name.
 */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex -- the point *is* to match controls
const CONTROL_CHARACTER = /[\u0000-\u001f]/;
/**
 * Characters NTFS cannot hold. `:` is included on purpose: it is what makes
 * `C:notes.txt` an "alternate data stream" on Windows — written, but invisible
 * in Explorer — and `resolveInside` would happily accept it as a relative path.
 */
const ILLEGAL_CHARACTER = /[<>:"|?*]/;

export type NameProblem =
  | "empty"
  | "separator"
  | "dot"
  | "device"
  | "too-long"
  | "control"
  | "illegal";

/**
 * Why `name` cannot be one path segment, or `null` when it can.
 *
 * Separators are refused rather than split: the renderer hands a name, not a
 * path, and quietly turning `a/b` into two directories would create something
 * the reader did not ask for.
 */
export function entryNameProblem(name: string): NameProblem | null {
  if (name.length === 0) return "empty";
  if (CONTROL_CHARACTER.test(name)) return "control";
  if (ILLEGAL_CHARACTER.test(name)) return "illegal";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (name === "." || name === "..") return "dot";
  if (name.endsWith(".") || name.endsWith(" ")) return "dot";
  if (WINDOWS_DEVICE_NAME.test(name)) return "device";
  if (name.length > MAX_ENTRY_NAME) return "too-long";
  return null;
}

/**
 * Clean a renderer-supplied *relative* path into git's forward-slash form.
 *
 * Returns null when any segment is a name the filesystem would rewrite, so a
 * bad name never reaches the disk. `..` is deliberately **not** rejected here:
 * `resolveInside` already refuses the climb-out and reports it as
 * `outside-root`, which is the answer callers act on. Rejecting it twice would
 * turn "you went outside the task" into "your file name is wrong".
 */
export function normaliseNewPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.includes("\0")) return null;
  const cleaned = value.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");
  const segments = cleaned.split("/").filter((segment) => segment !== ".");
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (segment === "..") continue;
    if (entryNameProblem(segment) !== null) return null;
  }
  return segments.join("/");
}

/** The relative path of `name` inside the directory `parent` ("" is the root). */
export function childPath(parent: string, name: string): string {
  return parent.length === 0 ? name : `${parent}/${name}`;
}

/** The directory part of a relative path, "" for a top-level entry. */
export function parentPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

export type WriteOutcome = { ok: true } | { ok: false; reason: "exists" | "not-found" | "failed"; message?: string };

/**
 * Keep the file's existing line endings when the new text uses only the other
 * style.
 *
 * Monaco hands text back with `\n` regardless of what the file used, so writing
 * that straight out rewrites every line of a CRLF file — a whole-file diff for
 * a one-line change, and on a repo with `core.autocrlf=true` a commit that
 * touches everything. A text that is already mixed, or that matches, is left
 * alone: at that point the caller meant what it wrote.
 */
export function withPreservedEol(previous: string, next: string): string {
  if (next.length === 0 || previous.length === 0) return next;
  const previousCrlf = previous.includes("\r\n");
  const previousBareLf = /(^|[^\r])\n/.test(previous);
  if (!previousCrlf || previousBareLf) return next;

  const nextCrlf = next.includes("\r\n");
  const nextBareLf = /(^|[^\r])\n/.test(next);
  if (nextCrlf || !nextBareLf) return next;
  return next.replace(/\r?\n/g, "\r\n");
}

/** Whole-file write, with the size ceiling and the EOL rule above. */
export async function writeTextFile(
  absolutePath: string,
  content: string,
): Promise<WriteOutcome & { bytes?: number }> {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_WRITE_BYTES) return { ok: false, reason: "failed", message: "too-large" };

  let previous = "";
  try {
    const info = await stat(absolutePath);
    if (!info.isFile()) return { ok: false, reason: "not-found" };
    previous = await readFile(absolutePath, "utf8");
  } catch {
    // A file that does not exist yet is legal: a code action can create one.
  }

  try {
    await writeFile(absolutePath, withPreservedEol(previous, content), "utf8");
    return { ok: true, bytes };
  } catch (error) {
    return { ok: false, reason: "failed", message: messageOf(error) };
  }
}

/**
 * Create one file or directory, refusing to touch an existing entry.
 *
 * `wx` for the file case is the atomic form of the same check: two windows
 * racing to create `a.md` must produce one file and one `exists`, not two
 * writes into the same path.
 */
export async function createEntry(
  absolutePath: string,
  kind: "file" | "directory",
): Promise<WriteOutcome> {
  try {
    if (kind === "directory") {
      await mkdir(absolutePath);
    } else {
      await writeFile(absolutePath, "", { encoding: "utf8", flag: "wx" });
    }
    return { ok: true };
  } catch (error) {
    const code = codeOf(error);
    if (code === "EEXIST") return { ok: false, reason: "exists" };
    if (code === "ENOENT") return { ok: false, reason: "not-found", message: "parent-missing" };
    return { ok: false, reason: "failed", message: messageOf(error) };
  }
}

/**
 * Rename or move one entry.
 *
 * The existence check is explicit rather than left to `rename`: on Windows a
 * rename onto an existing file fails with `EPERM`, which would surface as
 * "operation failed" instead of "that name is taken".
 */
export async function renameEntry(from: string, to: string): Promise<WriteOutcome> {
  if (from === to) return { ok: true };
  try {
    await stat(to);
    return { ok: false, reason: "exists" };
  } catch {
    // Free to use.
  }
  try {
    await stat(from);
  } catch {
    return { ok: false, reason: "not-found" };
  }
  try {
    // The destination's directory may be one the reader just created in the UI
    // but not on disk yet; creating it here keeps "move into new folder" from
    // failing on a technicality.
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    return { ok: true };
  } catch (error) {
    const code = codeOf(error);
    if (code === "EEXIST" || code === "EPERM" || code === "ENOTEMPTY") {
      return { ok: false, reason: "exists" };
    }
    return { ok: false, reason: "failed", message: messageOf(error) };
  }
}

function codeOf(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

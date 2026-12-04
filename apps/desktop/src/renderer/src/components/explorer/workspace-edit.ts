/**
 * Turning an LSP `WorkspaceEdit` into file contents.
 *
 * gopls answers `textDocument/rename` and `textDocument/codeAction` with edits
 * for every file the change touches, including files nobody has open. VS Code
 * applies them through its own text model layer; this window has no writable
 * model layer (the viewer is read-only), so the edits are applied to the text
 * read from disk and written back through the one write channel.
 *
 * That makes this module the only place that has to know LSP's coordinate
 * system: zero-based lines, and `character` counted in UTF-16 code units — which
 * is exactly what a JavaScript string index is, so no conversion is needed
 * beyond finding the line's start.
 */

import type { ExplorerFailureReason } from "../../../../shared/explorer-api";

export type LspPosition = { line: number; character: number };
export type LspRange = { start: LspPosition; end: LspPosition };
export type LspTextEdit = { range: LspRange; newText: string };

export type LspWorkspaceEdit = {
  /** uri → edits, used by servers that do not send document versions. */
  changes?: Record<string, LspTextEdit[]>;
  /** Newer form; may also carry create/rename/delete operations. */
  documentChanges?: unknown[];
};

export type FileEdits = { uri: string; edits: LspTextEdit[] };

/** Where each line starts, so a position can be turned into an offset. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

/**
 * The offset of one LSP position.
 *
 * Out-of-range positions are clamped instead of throwing: a stale edit for a
 * line that no longer exists should degrade to "append at the end", not blow up
 * in the middle of applying six other files' edits.
 */
function offsetOf(starts: number[], text: string, position: LspPosition): number {
  const line = Math.min(Math.max(Math.trunc(position.line), 0), starts.length - 1);
  const start = starts[line] ?? text.length;
  // A line ends at the next line's start minus the `\n`, and minus a `\r` when
  // the file uses CRLF — the carriage return belongs to the line ending, not to
  // the line's content, and LSP never counts it.
  let end = line + 1 < starts.length ? (starts[line + 1] ?? text.length) - 1 : text.length;
  if (end > start && text[end - 1] === "\r") end -= 1;
  const character = Math.min(Math.max(Math.trunc(position.character), 0), Math.max(end - start, 0));
  return start + character;
}

/**
 * Apply every edit of one file.
 *
 * Edits are applied from the end backwards: LSP ranges are positions in the
 * *original* text, so an earlier edit would otherwise shift every later one.
 * The order is derived from the ranges rather than from the array order, because
 * the protocol does not promise the array is sorted.
 */
export function applyTextEdits(text: string, edits: readonly LspTextEdit[]): string {
  if (edits.length === 0) return text;
  const starts = lineStarts(text);
  const resolved = edits
    .map((edit) => {
      const from = offsetOf(starts, text, edit.range.start);
      const to = offsetOf(starts, text, edit.range.end);
      return { from: Math.min(from, to), to: Math.max(from, to), newText: edit.newText };
    })
    .sort((left, right) => right.from - left.from);

  let next = text;
  for (const edit of resolved) {
    next = next.slice(0, edit.from) + edit.newText + next.slice(edit.to);
  }
  return next;
}

function asEdits(value: unknown): LspTextEdit[] | null {
  if (!Array.isArray(value)) return null;
  const edits: LspTextEdit[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const edit = candidate as { range?: unknown; newText?: unknown };
    const range = edit.range as LspRange | undefined;
    if (!range || !range.start || !range.end || typeof edit.newText !== "string") continue;
    edits.push({ range, newText: edit.newText });
  }
  return edits.length > 0 ? edits : null;
}

/**
 * Every file the edit changes, with its edits merged.
 *
 * Both wire shapes are read because servers are inconsistent about which one
 * they send, and a server that sends both (or repeats a file) must not have its
 * second copy of the edits applied on top of the first — that would double
 * every renamed occurrence. Create/rename/delete operations are skipped
 * deliberately: this window only knows how to write text, and pretending to
 * support a file rename here would leave the tree and the disk disagreeing.
 */
export function fileEdits(edit: LspWorkspaceEdit | null | undefined): FileEdits[] {
  if (!edit) return [];
  const merged = new Map<string, LspTextEdit[]>();

  const add = (uri: unknown, value: unknown) => {
    if (typeof uri !== "string") return;
    const edits = asEdits(value);
    if (!edits) return;
    const existing = merged.get(uri);
    merged.set(uri, existing ? [...existing, ...edits] : edits);
  };

  if (edit.changes) {
    for (const [uri, value] of Object.entries(edit.changes)) add(uri, value);
  }
  for (const change of edit.documentChanges ?? []) {
    if (typeof change !== "object" || change === null) continue;
    const record = change as { textDocument?: { uri?: unknown }; edits?: unknown };
    if (!record.textDocument) continue;
    add(record.textDocument.uri, record.edits);
  }

  return [...merged.entries()].map(([uri, edits]) => ({ uri, edits }));
}

/**
 * The operations this window cannot perform, so the caller can say so instead
 * of silently dropping them.
 */
export function unsupportedOperations(edit: LspWorkspaceEdit | null | undefined): string[] {
  const kinds: string[] = [];
  for (const change of edit?.documentChanges ?? []) {
    if (typeof change !== "object" || change === null) continue;
    const kind = (change as { kind?: unknown }).kind;
    if (typeof kind === "string" && (kind === "create" || kind === "rename" || kind === "delete")) {
      kinds.push(kind);
    }
  }
  return kinds;
}

/**
 * A `file://` URI as a path relative to `rootUri`.
 *
 * Returns null when the file is outside the root: a code action may legitimately
 * offer to edit something in another module, and that has to be refused rather
 * than written through a channel that would have to leave the task directory.
 */
export function relativeFromUri(uri: string, rootUri: string): string | null {
  const decode = (value: string) => decodeURIComponent(value.replace(/^file:\/\//, ""));
  let path: string;
  let root: string;
  try {
    path = decode(uri);
    root = decode(rootUri).replace(/\/+$/, "");
  } catch {
    // A malformed percent escape: not a path this can reason about.
    return null;
  }
  const normalise = (value: string) => value.replace(/\\/g, "/");
  const filePath = normalise(path);
  const rootPath = normalise(root);
  if (filePath === rootPath) return null;
  const prefix = rootPath.endsWith("/") ? rootPath : `${rootPath}/`;
  if (!filePath.startsWith(prefix)) return null;
  return filePath.slice(prefix.length);
}

/** What applying an edit needs from the outside world. */
export type WorkspaceIo = {
  /** Read one text file. Resolves to null when it is missing or not text. */
  read: (path: string) => Promise<string | null>;
  write: (
    path: string,
    text: string,
  ) => Promise<{ ok: true } | { ok: false; reason: ExplorerFailureReason }>;
};

export type ApplyOutcome =
  /** Nothing to write at all — no text edits reached this window. */
  | { kind: "nothing"; unsupported: string[] }
  /** A file could not be written; the ones already written stay written. */
  | { kind: "failed"; path: string; reason: ExplorerFailureReason; written: string[] }
  | {
      kind: "applied";
      written: string[];
      /** Files the edit mentioned but that live outside the root. */
      outside: string[];
      unsupported: string[];
    };

/**
 * Write one `WorkspaceEdit` through a caller-supplied IO pair.
 *
 * Three decisions are encoded here rather than at the call site:
 *
 * - **Files outside the root are skipped, not fatal.** gopls offers renames
 *   that reach into the module cache; the half of the answer inside the task is
 *   still the answer the reader asked for.
 * - **A file whose text does not change is not rewritten.** A rename that is a
 *   no-op for one file must not touch its mtime (and, with `core.autocrlf`, must
 *   not make the commit look like it touched that file).
 * - **A failed write stops the loop.** Later files may depend on the earlier
 *   ones; carrying on would apply half a rename and report success.
 */
export async function applyWorkspaceEditToDisk(
  edit: LspWorkspaceEdit | null | undefined,
  io: WorkspaceIo,
  rootUri: string,
): Promise<ApplyOutcome> {
  const files = fileEdits(edit);
  const unsupported = unsupportedOperations(edit);
  if (files.length === 0) return { kind: "nothing", unsupported };

  const written: string[] = [];
  const outside: string[] = [];
  for (const file of files) {
    const path = relativeFromUri(file.uri, rootUri);
    if (path === null) {
      outside.push(file.uri);
      continue;
    }
    const previous = await io.read(path);
    if (previous === null) continue;
    const next = applyTextEdits(previous, file.edits);
    if (next === previous) continue;
    const saved = await io.write(path, next);
    if (!saved.ok) return { kind: "failed", path, reason: saved.reason, written };
    written.push(path);
  }

  if (written.length === 0 && outside.length === 0) return { kind: "nothing", unsupported };
  return { kind: "applied", written, outside, unsupported };
}

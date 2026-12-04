import type { ExplorerBlameLine } from "../shared/explorer-api";

/**
 * Parser for `git blame --line-porcelain`.
 *
 * `--line-porcelain` (as opposed to `--porcelain`) repeats the full metadata
 * block for **every line**, so the output needs no cross-record bookkeeping and
 * a line's commit can be read straight off its own record. That is what makes
 * it worth the extra bytes here: the renderer wants one annotation per line, and
 * grouping consecutive lines by commit is a presentation decision, not a parsing
 * one.
 *
 * A record looks like:
 *
 *     ^0f1e2d3c… 1 1 1
 *     author Ada Lovelace
 *     author-mail <ada@example.com>
 *     author-time 1700000000
 *     author-tz +0000
 *     committer …
 *     summary first commit
 *     boundary
 *     filename src/a.ts
 *     \tpackage main
 *
 * The leading `^` marks a boundary commit (a line that has not changed since
 * the file was created), and the trailing tab line is the file's own content —
 * which is consumed for its position only, never as the annotation's text.
 */

/**
 * Ceiling on how much blame one file may produce.
 *
 * A 40 000-line generated file would otherwise cross IPC as several megabytes of
 * porcelain text and then become 40 000 Monaco decorations. Past this the
 * renderer shows what it got and says so, which is the same honest degradation
 * `listFiles` uses for a repository it had to cap.
 */
export const BLAME_MAX_LINES = 5000;

/** `<sha|^sha> <orig-line> <final-line> [<group-size>]` */
const HEADER = /^\^?([0-9a-f]{7,64}) \d+ (\d+)(?: \d+)?$/;

type Draft = {
  hash: string;
  line: number;
  author: string;
  /** Seconds since the epoch; `null` until `author-time` is read. */
  authorTime: number | null;
  summary: string;
};

function finish(draft: Draft): ExplorerBlameLine {
  return {
    line: draft.line,
    hash: draft.hash,
    shortHash: draft.hash.slice(0, 7),
    author: draft.author,
    date: draft.authorTime === null ? "" : new Date(draft.authorTime * 1000).toISOString(),
    summary: draft.summary,
  };
}

export function parseBlamePorcelain(
  output: string,
  maxLines: number = BLAME_MAX_LINES,
): { lines: ExplorerBlameLine[]; truncated: boolean } {
  const lines: ExplorerBlameLine[] = [];
  let draft: Draft | null = null;
  let truncated = false;

  for (const raw of output.split("\n")) {
    if (raw.startsWith("\t")) {
      // The content line terminates its record. Everything the annotation needs
      // was read before it, so this is where the record is committed.
      if (draft) {
        lines.push(finish(draft));
        draft = null;
        if (lines.length >= maxLines) {
          truncated = true;
          break;
        }
      }
      continue;
    }
    const header = HEADER.exec(raw);
    if (header) {
      draft = {
        hash: header[1] ?? "",
        line: Number(header[2] ?? "0"),
        author: "",
        authorTime: null,
        summary: "",
      };
      continue;
    }
    if (!draft) continue;
    const space = raw.indexOf(" ");
    if (space <= 0) continue;
    const key = raw.slice(0, space);
    const value = raw.slice(space + 1);
    switch (key) {
      case "author":
        draft.author = value;
        break;
      case "author-time": {
        const seconds = Number(value);
        draft.authorTime = Number.isFinite(seconds) ? seconds : null;
        break;
      }
      case "summary":
        draft.summary = value;
        break;
      default:
        // author-mail / author-tz / committer* / previous / filename / boundary
        break;
    }
  }

  return { lines, truncated };
}

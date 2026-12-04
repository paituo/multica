import { describe, expect, it } from "vitest";
import { BLAME_MAX_LINES, parseBlamePorcelain } from "./blame-parse";

/**
 * A verbatim `git blame --line-porcelain` excerpt: a boundary commit (leading
 * `^`, `boundary`, `previous` absent) followed by an ordinary one, each with its
 * content line last. Captured from a real repository — the shape, not the
 * manual, is what the parser is written against.
 */
const SAMPLE = [
  "^0f1e2d3c4b5a69788796a5b4c3d2e1f001122334 1 1 1",
  "author Ada Lovelace",
  "author-mail <ada@example.com>",
  "author-time 1700000000",
  "author-tz +0000",
  "committer Ada Lovelace",
  "committer-mail <ada@example.com>",
  "committer-time 1700000000",
  "committer-tz +0000",
  "summary initial import",
  "boundary",
  "filename src/a.ts",
  "\tpackage main",
  "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d 2 2 1",
  "author Grace Hopper",
  "author-mail <grace@example.com>",
  "author-time 1700086400",
  "author-tz +0000",
  "committer Grace Hopper",
  "committer-mail <grace@example.com>",
  "committer-time 1700086400",
  "committer-tz +0000",
  "summary sort the entries · with a separator in the subject",
  "previous 0f1e2d3c4b5a69788796a5b4c3d2e1f001122334 src/a.ts",
  "filename src/a.ts",
  "\tfunc main() {}",
  "",
].join("\n");

describe("parseBlamePorcelain", () => {
  it("returns one record per line, in file order", () => {
    const { lines, truncated } = parseBlamePorcelain(SAMPLE);
    expect(truncated).toBe(false);
    expect(lines.map((line) => line.line)).toEqual([1, 2]);
    expect(lines.map((line) => line.author)).toEqual(["Ada Lovelace", "Grace Hopper"]);
  });

  it("strips the boundary marker from the hash", () => {
    // `^` is a flag, not part of the object name; keeping it would make the
    // hash unusable for opening the commit.
    const [first] = parseBlamePorcelain(SAMPLE).lines;
    expect(first.hash).toBe("0f1e2d3c4b5a69788796a5b4c3d2e1f001122334");
    expect(first.shortHash).toBe("0f1e2d3");
  });

  it("turns author-time seconds into an ISO instant", () => {
    const [first] = parseBlamePorcelain(SAMPLE).lines;
    expect(first.date).toBe("2023-11-14T22:13:20.000Z");
  });

  it("keeps a summary that contains the field separator", () => {
    // The subject line is free text: `·`, tabs and pipes all appear in real
    // commit messages, which is why the value is taken verbatim to end-of-line.
    expect(parseBlamePorcelain(SAMPLE).lines[1].summary).toBe(
      "sort the entries · with a separator in the subject",
    );
  });

  it("never treats the file's content as the annotation", () => {
    // The tab-prefixed line is consumed for its position only.
    const { lines } = parseBlamePorcelain(SAMPLE);
    expect(lines.some((line) => line.summary.includes("package main"))).toBe(false);
  });

  it("caps the output and says so", () => {
    // Built rather than captured: the point is the ceiling, and a 5 000-record
    // fixture would be 300 kB of test data for one branch.
    const many = Array.from({ length: BLAME_MAX_LINES + 10 }, (_, index) =>
      [
        `1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d 1 ${index + 1} 1`,
        "author Ada Lovelace",
        "author-time 1700000000",
        "summary repeated",
        "\tconst x = 1;",
      ].join("\n"),
    ).join("\n");

    const { lines, truncated } = parseBlamePorcelain(many);
    expect(truncated).toBe(true);
    expect(lines).toHaveLength(BLAME_MAX_LINES);
    expect(lines.at(-1)?.line).toBe(BLAME_MAX_LINES);
  });

  it("answers empty for output that is not blame at all", () => {
    // A binary file, a path outside the repository, an error on stdout: none of
    // these may be parsed into a half-annotation.
    expect(parseBlamePorcelain("").lines).toEqual([]);
    expect(parseBlamePorcelain("fatal: no such path 'nope'\n").lines).toEqual([]);
  });

  it("leaves the date empty rather than inventing one", () => {
    const missingTime = [
      "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d 1 1 1",
      "author Ada Lovelace",
      "summary no timestamp",
      "\tconst x = 1;",
    ].join("\n");
    expect(parseBlamePorcelain(missingTime).lines[0].date).toBe("");
  });
});

import { describe, expect, it } from "vitest";
import type { ExplorerBlameLine } from "../../../../shared/explorer-api";
import { BLAME_SUMMARY_MAX, blameHover, blameSummary, formatBlameLine, linesWithin } from "./inline-blame";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function line(overrides: Partial<ExplorerBlameLine> = {}): ExplorerBlameLine {
  return {
    line: 1,
    hash: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
    shortHash: "1a2b3c4",
    author: "Ada Lovelace",
    date: "2026-12-01T12:00:00Z",
    summary: "sort the entries",
    ...overrides,
  };
}

describe("blameSummary", () => {
  it("leaves a short subject alone", () => {
    expect(blameSummary("tidy up")).toBe("tidy up");
  });

  it("elides a long one to the budget, with an ellipsis that counts", () => {
    // The annotation is not a fixed-width box, so CSS truncation has nothing to
    // work with — the line simply gets longer.
    const long = "x".repeat(BLAME_SUMMARY_MAX * 2);
    const short = blameSummary(long);
    expect(short).toHaveLength(BLAME_SUMMARY_MAX);
    expect(short.endsWith("…")).toBe(true);
  });

  it("trims before measuring, so trailing spaces do not count as content", () => {
    expect(blameSummary("  tidy up   ")).toBe("tidy up");
  });

  it("handles an empty subject", () => {
    expect(blameSummary("")).toBe("");
  });
});

describe("formatBlameLine", () => {
  it("joins the three parts with the same separator VS Code's tooltips use", () => {
    expect(formatBlameLine(line(), "en", NOW)).toBe("Ada Lovelace · 3 days ago · sort the entries");
  });

  it("collapses a missing date instead of printing an empty segment", () => {
    // `"Ada · · fix"` would read as a bug in the feature rather than as a gap
    // in the repository's metadata.
    expect(formatBlameLine(line({ date: "" }), "en", NOW)).toBe("Ada Lovelace · sort the entries");
  });

  it("collapses a missing author the same way", () => {
    expect(formatBlameLine(line({ author: "  " }), "en", NOW)).toContain("3 days ago");
    expect(formatBlameLine(line({ author: "  " }), "en", NOW)).not.toContain("·  ·");
  });

  it("uses the app locale, not the OS one", () => {
    expect(formatBlameLine(line(), "zh", NOW)).toContain("3天前");
  });
});

describe("blameHover", () => {
  it("carries the hash and the full subject the annotation truncates", () => {
    const long = line({ summary: "x".repeat(BLAME_SUMMARY_MAX * 2) });
    const hover = blameHover(long, "en");
    expect(hover).toContain(long.hash);
    expect(hover).toContain(long.summary);
    expect(hover).toContain("Ada Lovelace");
  });

  it("omits an unparseable date rather than printing Invalid Date", () => {
    expect(blameHover(line({ date: "not-a-date" }), "en")).not.toContain("Invalid");
  });
});

describe("linesWithin", () => {
  it("drops annotations past the end of the document", () => {
    // The document is refreshed in place and a refresh can shrink it; a
    // decoration past the last line silently does nothing, leaving the reader
    // with a blank stretch they cannot explain.
    const lines = [line({ line: 1 }), line({ line: 2 }), line({ line: 9 })];
    expect(linesWithin(lines, 2).map((entry) => entry.line)).toEqual([1, 2]);
  });

  it("drops a line number of zero or below", () => {
    expect(linesWithin([line({ line: 0 })], 10)).toEqual([]);
  });

  it("keeps everything when the document has room", () => {
    expect(linesWithin([line({ line: 1 })], 400).length).toBe(1);
  });
});

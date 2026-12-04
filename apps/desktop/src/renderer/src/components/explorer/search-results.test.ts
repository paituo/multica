import { describe, expect, it } from "vitest";
import type { ExplorerSearchFile } from "../../../../shared/explorer-api";
import {
  fillTemplate,
  formatElapsed,
  isSearchSortMode,
  nextSearchSortMode,
  scopedFiles,
  sortSearchFiles,
} from "./search-results";

function file(path: string, totalMatches: number): ExplorerSearchFile {
  return { path, totalMatches, matches: [] };
}

const input: ExplorerSearchFile[] = [file("src/a.ts", 2), file("src/b.ts", 7), file("src/c.ts", 2)];

describe("sortSearchFiles", () => {
  it("orders by path by default", () => {
    expect(sortSearchFiles(input, "path").map((entry) => entry.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
    ]);
  });

  it("orders by match count, breaking ties on path", () => {
    // b leads on count; a and c tie at two, so the tie-break decides and the
    // order does not depend on the engine's thread scheduling.
    expect(sortSearchFiles(input, "matches").map((entry) => entry.path)).toEqual([
      "src/b.ts",
      "src/a.ts",
      "src/c.ts",
    ]);
  });

  it("does not mutate the array it was given", () => {
    const before = [...input];
    sortSearchFiles(input, "matches");
    expect(input).toEqual(before);
  });

  it("breaks a tie on path rather than on input order", () => {
    const reversed = [file("b.ts", 1), file("a.ts", 1)];
    expect(sortSearchFiles(reversed, "matches").map((entry) => entry.path)).toEqual(["a.ts", "b.ts"]);
  });
});

describe("formatElapsed", () => {
  it("uses milliseconds below a second", () => {
    expect(formatElapsed(0)).toBe("0 ms");
    expect(formatElapsed(41.4)).toBe("41 ms");
    expect(formatElapsed(999)).toBe("999 ms");
  });

  it("switches to seconds with one decimal", () => {
    expect(formatElapsed(1_000)).toBe("1.0 s");
    expect(formatElapsed(12_403)).toBe("12.4 s");
  });

  it("never prints a negative or a NaN", () => {
    expect(formatElapsed(-5)).toBe("0 ms");
    expect(formatElapsed(Number.NaN)).toBe("0 ms");
  });
});

describe("fillTemplate", () => {
  it("substitutes every named placeholder", () => {
    expect(fillTemplate("命中 {files} 个文件 · {ms}", { files: 3, ms: "40 ms" })).toBe(
      "命中 3 个文件 · 40 ms",
    );
  });

  it("leaves an unknown placeholder visible", () => {
    // A visible {oops} is reportable; a silently empty gap is not.
    expect(fillTemplate("{files} {oops}", { files: 1 })).toBe("1 {oops}");
  });
});

describe("sort mode cycling", () => {
  it("alternates between the two orders", () => {
    expect(nextSearchSortMode("path")).toBe("matches");
    expect(nextSearchSortMode("matches")).toBe("path");
  });

  it("only accepts a known mode", () => {
    expect(isSearchSortMode("matches")).toBe(true);
    expect(isSearchSortMode("size")).toBe(false);
  });
});

describe("scopedFiles", () => {
  const selection = { repoId: "root", path: "src/app.ts" };

  it("does not restrict the workspace scope", () => {
    expect(scopedFiles("workspace", "root", selection)).toBeUndefined();
  });

  it("restricts the selection scope to the one file", () => {
    expect(scopedFiles("selection", "root", selection)).toEqual(["src/app.ts"]);
  });

  it("does not restrict a repository the selection is not in", () => {
    // A multi-repo task has several searches in flight; the file belongs to one
    // of them, and scoping the others to it would empty them out.
    expect(scopedFiles("selection", "dir:other", selection)).toBeUndefined();
  });

  it("does not restrict when nothing is selected", () => {
    expect(scopedFiles("selection", "root", null)).toBeUndefined();
  });
});

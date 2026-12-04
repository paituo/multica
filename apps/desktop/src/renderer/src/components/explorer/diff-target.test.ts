import { describe, expect, it } from "vitest";
import { diffTabKey, encodeDiffTarget, parseDiffTarget } from "./diff-target";

describe("encodeDiffTarget / parseDiffTarget", () => {
  it("round-trips a working-tree diff", () => {
    const encoded = encodeDiffTarget("src/a.ts", null, "worktree");
    expect(parseDiffTarget(encoded)).toEqual({
      filePath: "src/a.ts",
      base: null,
      side: "worktree",
    });
  });

  it("keeps the base commit and the index side apart", () => {
    const encoded = encodeDiffTarget("src/a.ts", "abc123", "index");
    expect(parseDiffTarget(encoded)).toEqual({
      filePath: "src/a.ts",
      base: "abc123",
      side: "index",
    });
    // The side has to survive as a value, not as a flag on the base: a staged
    // diff has a base too.
    expect(parseDiffTarget(encoded).base).toBe("abc123");
  });

  it("reads a tab saved before the side existed as a worktree diff", () => {
    // Exactly what the previous release wrote: `path\0base`.
    expect(parseDiffTarget("src/a.ts\u0000deadbeef")).toEqual({
      filePath: "src/a.ts",
      base: "deadbeef",
      side: "worktree",
    });
    expect(parseDiffTarget("src/a.ts")).toEqual({
      filePath: "src/a.ts",
      base: null,
      side: "worktree",
    });
  });

  it("treats an unknown side as worktree rather than as index", () => {
    // Guessing "index" would ask the main process for a blob the file may not
    // have, and a tab that opens empty is worse than one showing the disk copy.
    expect(parseDiffTarget("a.ts\u0000\u0000merge").side).toBe("worktree");
  });

  it("keeps a Windows drive letter in the path intact", () => {
    // Windows drive letters and colons are legal in a path; only NUL separates.
    expect(parseDiffTarget(encodeDiffTarget("C:/w/a.ts", "HEAD", "index")).filePath).toBe("C:/w/a.ts");
  });
});

describe("diffTabKey", () => {
  it("gives the staged and unstaged halves of one file separate tabs", () => {
    expect(diffTabKey("src/a.ts", "index")).not.toBe(diffTabKey("src/a.ts", "worktree"));
  });

  it("leaves the working-tree key equal to the path, as it always was", () => {
    expect(diffTabKey("src/a.ts", "worktree")).toBe("src/a.ts");
  });
});

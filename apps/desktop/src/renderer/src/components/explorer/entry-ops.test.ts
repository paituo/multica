import { describe, expect, it } from "vitest";
import {
  canDropInto,
  dropDirectory,
  isSelfOrDescendant,
  nameOf,
  parentOf,
  renamedPath,
  writeFailureText,
} from "./entry-ops";
import { EXPLORER_STRINGS } from "./strings";

describe("parentOf / nameOf", () => {
  it("treats a top-level entry as living at the root", () => {
    expect(parentOf("a.md")).toBe("");
    expect(parentOf("src/a.md")).toBe("src");
    expect(parentOf("a/b/c.md")).toBe("a/b");
  });

  it("returns the last segment as the name", () => {
    expect(nameOf("a.md")).toBe("a.md");
    expect(nameOf("a/b/c.md")).toBe("c.md");
  });
});

describe("renamedPath", () => {
  it("stays inside the entry's own directory", () => {
    expect(renamedPath("src/a.ts", "b.ts")).toBe("src/b.ts");
    expect(renamedPath("a.ts", "b.ts")).toBe("b.ts");
    expect(renamedPath("a/b/c.ts", "d.ts")).toBe("a/b/d.ts");
  });

  it("does not treat a dot in the name as a directory", () => {
    expect(renamedPath("src/a.test.ts", "a.spec.ts")).toBe("src/a.spec.ts");
  });
});

describe("isSelfOrDescendant", () => {
  it("counts the path itself", () => {
    expect(isSelfOrDescendant("src", "src")).toBe(true);
  });

  it("counts anything under it", () => {
    expect(isSelfOrDescendant("src/a.ts", "src")).toBe(true);
    expect(isSelfOrDescendant("src/deep/a.ts", "src")).toBe(true);
  });

  it("does not match a sibling that merely shares a prefix", () => {
    expect(isSelfOrDescendant("src2/a.ts", "src")).toBe(false);
    expect(isSelfOrDescendant("src2", "src")).toBe(false);
  });
});

describe("canDropInto", () => {
  it("allows a move into another directory", () => {
    expect(canDropInto("a.ts", "src")).toBe(true);
    expect(canDropInto("src/a.ts", "")).toBe(true);
    expect(canDropInto("src/a.ts", "src/sub")).toBe(true);
  });

  it("refuses a drop into the directory it already lives in", () => {
    expect(canDropInto("src/a.ts", "src")).toBe(false);
    expect(canDropInto("a.ts", "")).toBe(false);
  });

  it("refuses a folder dropped into itself or its own descendant", () => {
    // Both would move the destination inside the thing being moved.
    expect(canDropInto("src", "src")).toBe(false);
    expect(canDropInto("src", "src/deep")).toBe(false);
    expect(canDropInto("src/", "src/deep")).toBe(false);
  });

  it("allows a folder moved to a sibling directory", () => {
    expect(canDropInto("src", "docs")).toBe(true);
    // A top-level folder dropped on the root is already there.
    expect(canDropInto("src", "")).toBe(false);
  });

  it("refuses an empty source", () => {
    expect(canDropInto("", "src")).toBe(false);
  });
});

describe("dropDirectory", () => {
  it("uses a folder row as its own destination", () => {
    expect(dropDirectory("src", true)).toBe("src");
  });

  it("uses a file row's parent, so dropping next to a file works", () => {
    expect(dropDirectory("src/a.ts", false)).toBe("src");
    expect(dropDirectory("a.ts", false)).toBe("");
  });
});

describe("writeFailureText", () => {
  const strings = EXPLORER_STRINGS.zh;

  it("explains a taken name", () => {
    expect(writeFailureText(strings, "exists", strings.createFailed)).toBe(strings.entryExists);
  });

  it("treats a name the OS would rewrite and a climb-out the same way", () => {
    expect(writeFailureText(strings, "invalid-name", strings.renameFailed)).toBe(
      strings.entryInvalidName,
    );
    expect(writeFailureText(strings, "outside-root", strings.renameFailed)).toBe(
      strings.entryInvalidName,
    );
  });

  it("falls back to the command's own headline for anything else", () => {
    expect(writeFailureText(strings, "failed", strings.deleteFailed)).toBe(strings.deleteFailed);
    expect(writeFailureText(strings, "no-git", strings.deleteFailed)).toBe(strings.deleteFailed);
  });
});

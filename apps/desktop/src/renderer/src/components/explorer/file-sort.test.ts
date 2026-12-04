import { beforeEach, describe, expect, it } from "vitest";
import {
  FILE_SORT_MODES,
  FILE_SORT_STORAGE_KEY,
  compareNodes,
  isFileSortMode,
  nextFileSortMode,
  readFileSortMode,
  writeFileSortMode,
  type SortableNode,
} from "./file-sort";

const file = (name: string): SortableNode => ({ name, dir: false });
const dir = (name: string): SortableNode => ({ name, dir: true });

/** Sort a copy, so an expectation cannot be satisfied by input order. */
function order(nodes: SortableNode[], mode: "name" | "type"): string[] {
  return [...nodes].sort(compareNodes(mode)).map((node) => node.name);
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("compareNodes", () => {
  it("keeps directories above files in both modes", () => {
    // A tree whose folders are scattered among its files is unusable, whatever
    // the secondary key says.
    for (const mode of FILE_SORT_MODES) {
      expect(order([file("a.ts"), dir("z-dir"), file("b.ts")], mode)[0]).toBe("z-dir");
    }
  });

  it("orders by name", () => {
    expect(order([file("c.ts"), file("a.ts"), file("b.ts")], "name")).toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
  });

  it("groups by extension, then by name, in type order", () => {
    // The whole point of "by type": the two `.ts` files end up adjacent instead
    // of being split by a `.go` file that sorts between them by name.
    expect(
      order([file("b.ts"), file("a.go"), file("a.ts"), file("c.ts")], "type"),
    ).toEqual(["a.go", "a.ts", "b.ts", "c.ts"]);
  });

  it("puts extensionless names first in type order", () => {
    expect(order([file("a.ts"), file("Makefile"), file("b.py")], "type")).toEqual([
      "Makefile",
      "b.py",
      "a.ts",
    ]);
    // …but they still sort alphabetically among themselves.
    expect(order([file("z-script"), file("Makefile")], "type")).toEqual([
      "Makefile",
      "z-script",
    ]);
  });

  it("does not treat a leading dot as an extension", () => {
    // `.gitignore` has no extension: "gitignore" is a name, not a type, and
    // sorting it under `g` would put it between `.go` files and `.h` files.
    expect(order([file(".gitignore"), file("a.ts")], "type")).toEqual([".gitignore", "a.ts"]);
  });

  it("compares extensions case-insensitively", () => {
    // `README.MD` and `notes.md` are the same kind; sorting them apart by case
    // would defeat the mode.
    expect(order([file("a.TS"), file("b.md"), file("c.ts")], "type")).toEqual([
      "b.md",
      "a.TS",
      "c.ts",
    ]);
  });

  it("is a total order: equal names compare equal rather than flipping", () => {
    // `Array.prototype.sort`'s stability is only guaranteed for a comparator
    // that returns 0 for equal keys, so a leftover tiebreak here would show up
    // as jitter between renders.
    expect(compareNodes("type")(file("a.ts"), file("a.ts"))).toBe(0);
    expect(compareNodes("name")(dir("src"), dir("src"))).toBe(0);
  });
});

describe("the mode switch", () => {
  it("alternates between the two available modes", () => {
    expect(nextFileSortMode("name")).toBe("type");
    expect(nextFileSortMode("type")).toBe("name");
  });

  it("has exactly two modes, because modified time is not available", () => {
    // Not an oversight: `git ls-files` carries no mtimes, and stating 20 000
    // paths to get them would block the tree open. See `file-sort.ts`.
    expect([...FILE_SORT_MODES]).toEqual(["name", "type"]);
  });

  it("rejects anything that is not a mode", () => {
    expect(isFileSortMode("name")).toBe(true);
    expect(isFileSortMode("type")).toBe(true);
    expect(isFileSortMode("modified")).toBe(false);
    expect(isFileSortMode(null)).toBe(false);
    expect(isFileSortMode(undefined)).toBe(false);
  });
});

describe("persistence", () => {
  it("defaults to name when nothing was stored", () => {
    expect(readFileSortMode()).toBe("name");
  });

  it("round-trips the choice", () => {
    writeFileSortMode("type");
    expect(window.localStorage.getItem(FILE_SORT_STORAGE_KEY)).toBe("type");
    expect(readFileSortMode()).toBe("type");
  });

  it("ignores a stored value it does not understand", () => {
    // A key written by a future version, or by hand: the tree must still open.
    window.localStorage.setItem(FILE_SORT_STORAGE_KEY, "modified");
    expect(readFileSortMode()).toBe("name");
  });

  it("survives storage that throws", () => {
    // Private mode and locked-down webviews throw on access, not on write.
    const getItem = window.localStorage.getItem;
    const setItem = window.localStorage.setItem;
    try {
      window.localStorage.getItem = () => {
        throw new Error("denied");
      };
      window.localStorage.setItem = () => {
        throw new Error("denied");
      };
      expect(readFileSortMode()).toBe("name");
      expect(() => writeFileSortMode("type")).not.toThrow();
    } finally {
      window.localStorage.getItem = getItem;
      window.localStorage.setItem = setItem;
    }
  });
});

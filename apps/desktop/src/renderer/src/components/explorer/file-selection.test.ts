import { describe, expect, it } from "vitest";
import { orderedSelection, rangeSelected, toggleSelected } from "./file-selection";

/** Display order, as the tree renders it: folders lead, then names. */
const ORDER = ["src", "src/a.ts", "src/b.ts", "src/deep", "src/deep/c.ts", "README.md"];

describe("toggleSelected", () => {
  it("adds a row that was not selected", () => {
    expect([...toggleSelected(new Set(), "src/a.ts")]).toEqual(["src/a.ts"]);
  });

  it("removes a row that was", () => {
    // Ctrl-click on an already-picked row takes it back out — that is the only
    // way to correct a mis-click without starting over.
    expect([...toggleSelected(new Set(["src/a.ts", "src/b.ts"]), "src/a.ts")]).toEqual([
      "src/b.ts",
    ]);
  });

  it("leaves the argument alone", () => {
    // The set is React state; mutating it in place would skip the re-render.
    const before = new Set(["src/a.ts"]);
    toggleSelected(before, "src/b.ts");
    expect([...before]).toEqual(["src/a.ts"]);
  });
});

describe("rangeSelected", () => {
  it("selects both endpoints and everything between them", () => {
    expect([...rangeSelected(ORDER, "src/a.ts", "src/deep/c.ts")]).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/deep",
      "src/deep/c.ts",
    ]);
  });

  it("works upwards as well as downwards", () => {
    // Shift-clicking above the anchor has to give the same set, not an empty one.
    expect([...rangeSelected(ORDER, "src/deep/c.ts", "src/a.ts")]).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/deep",
      "src/deep/c.ts",
    ]);
  });

  it("replaces rather than merges, so dragging the range shrinks it", () => {
    // The anchor does not move during a Shift-click, so a second Shift-click on
    // a nearer row must *drop* the rows beyond it.
    const wide = rangeSelected(ORDER, "src", "README.md");
    expect(wide.size).toBe(6);
    const narrow = rangeSelected(ORDER, "src", "src/b.ts");
    expect([...narrow]).toEqual(["src", "src/a.ts", "src/b.ts"]);
  });

  it("selects one row when both ends are the same", () => {
    expect([...rangeSelected(ORDER, "src/b.ts", "src/b.ts")]).toEqual(["src/b.ts"]);
  });

  it("falls back to the clicked row when the anchor is no longer on screen", () => {
    // The anchor was filtered away or folded into a collapsed folder between
    // the two clicks. Selecting a range the reader cannot see would be worse
    // than selecting the row they did click.
    expect([...rangeSelected(ORDER, "src/gone.ts", "src/b.ts")]).toEqual(["src/b.ts"]);
    expect([...rangeSelected([], "src/a.ts", "src/b.ts")]).toEqual(["src/b.ts"]);
  });
});

describe("orderedSelection", () => {
  it("follows display order, not the order rows were clicked", () => {
    // Pick them bottom-up; the copy has to come out top-down, because that is
    // the list the reader can check against the tree.
    const selection = new Set(["README.md", "src/b.ts", "src"]);
    expect(orderedSelection(ORDER, selection)).toEqual(["src", "src/b.ts", "README.md"]);
  });

  it("drops rows that are no longer on screen", () => {
    // Selected, then folded away: emitting the path would put a name in the
    // clipboard that is not in the tree.
    const selection = new Set(["src/deep/c.ts", "src/a.ts"]);
    expect(orderedSelection(["src", "src/a.ts"], selection)).toEqual(["src/a.ts"]);
  });

  it("answers empty for an empty selection", () => {
    expect(orderedSelection(ORDER, new Set())).toEqual([]);
  });
});

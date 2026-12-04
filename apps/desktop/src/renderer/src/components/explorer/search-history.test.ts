import { beforeEach, describe, expect, it } from "vitest";
import {
  pushSearchHistory,
  readSearchHistory,
  stepHistoryIndex,
  writeSearchHistory,
  SEARCH_HISTORY_LIMIT,
} from "./search-history";

beforeEach(() => {
  window.localStorage.clear();
});

describe("pushSearchHistory", () => {
  it("puts the newest term first", () => {
    expect(pushSearchHistory(["a"], "b")).toEqual(["b", "a"]);
  });

  it("moves a repeat to the front instead of duplicating it", () => {
    expect(pushSearchHistory(["b", "a"], "a")).toEqual(["a", "b"]);
  });

  it("treats case variants as the same term and keeps the newer spelling", () => {
    // Searching `Panic` after `panic` is one entry, spelled the way the reader
    // last meant it.
    expect(pushSearchHistory(["panic", "other"], "Panic")).toEqual(["Panic", "other"]);
  });

  it("trims and ignores a blank term", () => {
    expect(pushSearchHistory(["a"], "   ")).toEqual(["a"]);
    expect(pushSearchHistory([], "  spaced  ")).toEqual(["spaced"]);
  });

  it("caps the list", () => {
    const full = Array.from({ length: SEARCH_HISTORY_LIMIT }, (_, index) => `term-${index}`);
    const next = pushSearchHistory(full, "fresh");
    expect(next).toHaveLength(SEARCH_HISTORY_LIMIT);
    expect(next[0]).toBe("fresh");
    expect(next).not.toContain(`term-${SEARCH_HISTORY_LIMIT - 1}`);
  });
});

describe("stepHistoryIndex", () => {
  it("does nothing when there is nothing to browse", () => {
    expect(stepHistoryIndex(-1, -1, 0)).toBe(-1);
    expect(stepHistoryIndex(0, 1, 0)).toBe(-1);
  });

  it("starts at the newest entry on the first arrow-up", () => {
    expect(stepHistoryIndex(-1, -1, 3)).toBe(0);
  });

  it("does not enter the list on arrow-down from the box", () => {
    // The reader has not typed anything to replace; moving down from the input
    // must not silently pick the oldest term.
    expect(stepHistoryIndex(-1, 1, 3)).toBe(-1);
  });

  it("walks the list and stops at both ends", () => {
    expect(stepHistoryIndex(0, 1, 3)).toBe(1);
    expect(stepHistoryIndex(2, 1, 3)).toBe(-1);
    expect(stepHistoryIndex(0, -1, 3)).toBe(0);
  });
});

describe("search history persistence", () => {
  it("round-trips through localStorage", () => {
    writeSearchHistory(["alpha", "beta"]);
    expect(readSearchHistory()).toEqual(["alpha", "beta"]);
  });

  it("reads nothing from an empty store", () => {
    expect(readSearchHistory()).toEqual([]);
  });

  it("survives a corrupt entry", () => {
    window.localStorage.setItem("multica_explorer_search_history", "{not json");
    expect(readSearchHistory()).toEqual([]);
  });

  it("drops entries that are not usable terms", () => {
    window.localStorage.setItem(
      "multica_explorer_search_history",
      JSON.stringify(["ok", 42, "", "   ", null, "also ok"]),
    );
    expect(readSearchHistory()).toEqual(["ok", "also ok"]);
  });

  it("never stores more than the cap", () => {
    writeSearchHistory(Array.from({ length: 40 }, (_, index) => `term-${index}`));
    expect(readSearchHistory()).toHaveLength(SEARCH_HISTORY_LIMIT);
  });
});

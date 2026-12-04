import { describe, expect, it } from "vitest";
import { HISTORY_LIMIT, navigateHistory, nextMru, pushHistory, pushMru, type History } from "./tab-history";

const all = () => true;

describe("pushHistory", () => {
  it("appends a new visit and moves the cursor to it", () => {
    let history: History = { entries: [], index: -1 };
    history = pushHistory(history, "a");
    history = pushHistory(history, "b");
    expect(history).toEqual({ entries: ["a", "b"], index: 1 });
  });

  it("ignores a repeat of the current entry", () => {
    const history = pushHistory({ entries: ["a", "b"], index: 1 }, "b");
    expect(history.entries).toHaveLength(2);
  });

  it("truncates the forward branch when a new tab is opened after going back", () => {
    // a → b → c, back to b, then d: "forward to c" must be gone.
    let history: History = { entries: ["a", "b", "c"], index: 1 };
    history = pushHistory(history, "d");
    expect(history.entries).toEqual(["a", "b", "d"]);
    expect(history.index).toBe(2);
  });

  it("drops the oldest entries past the limit", () => {
    let history: History = { entries: [], index: -1 };
    for (let index = 0; index < HISTORY_LIMIT + 10; index += 1) history = pushHistory(history, `t${index}`);
    expect(history.entries).toHaveLength(HISTORY_LIMIT);
    expect(history.entries[0]).toBe("t10");
    expect(history.index).toBe(HISTORY_LIMIT - 1);
  });
});

describe("navigateHistory", () => {
  const history: History = { entries: ["task", "a", "b"], index: 2 };

  it("walks back and forward", () => {
    const back = navigateHistory(history, -1, all);
    expect(back.id).toBe("a");
    const forward = navigateHistory(back.history, 1, all);
    expect(forward.id).toBe("b");
  });

  it("reports no target at either end rather than wrapping", () => {
    expect(navigateHistory(history, 1, all).id).toBeNull();
    const first = navigateHistory({ entries: ["task"], index: 0 }, -1, all);
    expect(first.id).toBeNull();
    // The history itself must be untouched when there is nowhere to go.
    expect(first.history).toEqual({ entries: ["task"], index: 0 });
  });

  it("skips entries whose tab has been closed", () => {
    // `b` was closed: back from `c` lands on `a`, not on a resurrected `b`.
    const closed = navigateHistory({ entries: ["a", "b", "c"], index: 2 }, -1, (id) => id !== "b");
    expect(closed.id).toBe("a");
  });
});

describe("MRU ordering", () => {
  it("moves the used entry to the front without duplicating it", () => {
    expect(pushMru(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(pushMru(["a", "b"], "z")).toEqual(["z", "a", "b"]);
  });

  it("cycles by recency, wrapping at the end", () => {
    expect(nextMru(["c", "b", "a"], "c", all)).toBe("b");
    expect(nextMru(["c", "b", "a"], "a", all)).toBe("c");
  });

  it("has nowhere to go with a single open tab", () => {
    expect(nextMru(["a"], "a", all)).toBeNull();
    // A closed tab still in the MRU list must not be reachable.
    expect(nextMru(["a", "gone"], "a", (id) => id !== "gone")).toBeNull();
  });
});

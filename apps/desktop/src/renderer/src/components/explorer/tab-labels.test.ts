import { describe, expect, it } from "vitest";
import type { ExplorerTab } from "@/stores/explorer-tabs";
import { computeTabLabels } from "./tab-labels";

const tab = (id: string, path: string, extra: Partial<ExplorerTab> = {}): ExplorerTab => ({
  id,
  kind: "file",
  title: path,
  path,
  ...extra,
});

const label = (tabs: ExplorerTab[], id: string, repoLabel?: (repoId: string | null) => string | null) =>
  computeTabLabels(tabs, repoLabel).get(id);

describe("computeTabLabels", () => {
  it("shows the file name alone when it is unique", () => {
    const tabs = [tab("a", "src/app.ts"), tab("b", "README.md")];
    expect(label(tabs, "a")).toEqual({ name: "app.ts", description: null });
    expect(label(tabs, "b")).toEqual({ name: "README.md", description: null });
  });

  it("adds the shortest distinguishing parent when two tabs share a name", () => {
    const tabs = [tab("a", "src/a/index.ts"), tab("b", "src/b/index.ts")];
    expect(label(tabs, "a")).toEqual({ name: "index.ts", description: "a" });
    expect(label(tabs, "b")).toEqual({ name: "index.ts", description: "b" });
  });

  it("grows the suffix only as far as it has to", () => {
    // `pkg/x/a.ts` vs `pkg/y/a.ts`: the last parent segment already separates
    // them, so the description stays one segment deep.
    const shallow = [tab("a", "pkg/x/a.ts"), tab("b", "pkg/y/a.ts")];
    expect(label(shallow, "a")?.description).toBe("x");

    // Both live in an `index` folder, so one segment is not enough.
    const deep = [tab("c", "one/index/a.ts"), tab("d", "two/index/a.ts")];
    expect(label(deep, "c")?.description).toBe("one/index");
    expect(label(deep, "d")?.description).toBe("two/index");
  });

  it("falls back to the repository when the relative paths collide", () => {
    // One `src/main.ts` per checkout: directories cannot separate them.
    const tabs = [
      tab("a", "src/main.ts", { repoId: "dir:api" }),
      tab("b", "src/main.ts", { repoId: "dir:web" }),
    ];
    const labels = computeTabLabels(tabs, (repoId) => (repoId === "dir:api" ? "api" : "web"));
    expect(labels.get("a")).toEqual({ name: "main.ts", description: "api/src/main.ts" });
    expect(labels.get("b")).toEqual({ name: "main.ts", description: "web/src/main.ts" });
  });

  it("leaves the task tab and commit tabs on their own titles", () => {
    const tabs: ExplorerTab[] = [
      { id: "task", kind: "task", title: "Task details" },
      tab("c", "src/a.ts\u0000abc123", { kind: "commit", title: "a.ts · abc123" }),
    ];
    const labels = computeTabLabels(tabs);
    expect(labels.get("task")).toEqual({ name: "Task details", description: null });
    expect(labels.get("c")).toEqual({ name: "a.ts · abc123", description: null });
  });

  it("ignores the diff NUL suffix when deciding what a tab is called", () => {
    const tabs = [tab("d", "src/a.ts\u0000deadbeef", { kind: "diff" })];
    expect(label(tabs, "d")).toEqual({ name: "a.ts", description: null });
  });
});

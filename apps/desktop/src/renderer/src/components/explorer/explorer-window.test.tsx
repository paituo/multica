import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplorerWindowContext } from "../../../../shared/explorer-window";
import { useExplorerTabs, explorerTabId } from "@/stores/explorer-tabs";
import { EXPLORER_STRINGS } from "./strings";

// The three complaints this file exists for:
//
//   1. the rail's Files/Git buttons "reloaded the list" — both panels were
//      conditionally rendered, so each switch unmounted one and re-ran four git
//      commands for it;
//   2. switching between open file and diff tabs "reloaded" — the viewer was
//      unmounted, re-read over IPC and rebuilt its Monaco model;
//   3. the timeline sat under the editor instead of under the file tree.
//
// Every assertion below is about *requests*, not pixels: the point is that a
// switch costs nothing, and a mock that counts calls proves it.

const tabs = vi.hoisted(() => ({
  mounts: [] as string[],
  unmounts: [] as string[],
}));

/** Stands in for Monaco; counts mounts so "kept alive" is checkable. */
vi.mock("./file-viewer", async () => {
  const React = await import("react");
  return {
    FileViewer: ({ path, visible }: { path: string; visible: boolean }) => {
      React.useEffect(() => {
        tabs.mounts.push(path);
        return () => {
          tabs.unmounts.push(path);
        };
      }, [path]);
      return React.createElement("div", {
        "data-testid": `viewer:${path}`,
        "data-visible": String(visible),
      });
    },
  };
});

vi.mock("./diff-view", async () => {
  const React = await import("react");
  return {
    DiffView: ({ path }: { path?: string }) =>
      React.createElement("div", { "data-testid": `diff:${path ?? ""}` }),
  };
});

vi.mock("../issue-window", async () => {
  const React = await import("react");
  return { IssueWindow: () => React.createElement("div", { "data-testid": "issue-window" }) };
});

/**
 * The real panel reads Monaco's marker service, and importing `monaco-setup`
 * pulls the editor's own CSS — which Vitest cannot load out of `node_modules`.
 * The grouping rules (`problems.test.ts`) and the editor switches
 * (`lsp-editor-options.test.ts`) are covered on their own; here only the wiring
 * matters.
 */
vi.mock("./problems-panel", async () => {
  const React = await import("react");
  return {
    useProblemMarkers: () => [],
    ProblemsPanel: () => React.createElement("div", { "data-testid": "problems-panel" }),
  };
});

// The auth store is a registered singleton created at app boot; the window only
// reads two fields from it.
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector: (state: { user: unknown; isLoading: boolean }) => unknown) =>
    selector({ user: { id: "user-1" }, isLoading: false }),
}));

// `useExplorerStrings` resolves through i18next; pinning it to the English
// dictionary keeps the assertions readable without booting a provider.
vi.mock("./strings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./strings")>();
  return { ...actual, useExplorerStrings: () => actual.EXPLORER_STRINGS.en };
});

vi.mock("../window-toolbar", () => ({ TRAFFIC_LIGHT_CLEARANCE: 78 }));

const strings = EXPLORER_STRINGS.en;

const listFiles = vi.fn();
const gitStatus = vi.fn();
const repos = vi.fn();
const gitLog = vi.fn();
const branchState = vi.fn();
const fileHistory = vi.fn();
const filePair = vi.fn();
const rootInfo = vi.fn();

const context: ExplorerWindowContext = {
  kind: "explorer",
  path: "/acme/issues/MUL-1",
  title: "MUL-1",
  worktree: "/worktree/MUL-1",
  project: null,
  branch: "main",
  workspaceSlug: "acme",
  issueId: "issue-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  tabs.mounts.length = 0;
  tabs.unmounts.length = 0;
  window.localStorage.clear();

  rootInfo.mockResolvedValue({
    ok: true,
    worktree: "/worktree/MUL-1",
    project: null,
    branch: "main",
    label: "MUL-1",
    defaultTarget: "worktree",
    worktreeGone: false,
  });
  listFiles.mockResolvedValue({ ok: true, files: ["a.ts", "b.ts", "src/c.ts"], truncated: false });
  gitStatus.mockResolvedValue({ ok: true, entries: [], truncated: false, base: null, baseStrategy: "head" });
  // One repository at the root, which is the shape of a task whose worktree is
  // its own checkout. The panels list one section for it.
  repos.mockResolvedValue({
    ok: true,
    repos: [
      {
        id: "root",
        label: "MUL-1",
        path: "/worktree/MUL-1",
        relativePath: "",
        isRoot: true,
        isRepo: true,
        branch: "main",
        pending: 0,
        initialized: true,
      },
    ],
  });
  gitLog.mockResolvedValue({ ok: true, commits: [], branch: "main", truncated: false });
  branchState.mockResolvedValue({
    ok: true,
    branch: "main",
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    base: null,
    unpushed: [],
    pushedOnBranch: [],
    truncated: false,
  });
  fileHistory.mockResolvedValue({ ok: true, revisions: [], truncated: false });
  filePair.mockResolvedValue({
    ok: true,
    original: "",
    modified: "",
    originalPath: "src/c.ts",
    modifiedPath: "src/c.ts",
    problem: null,
  });

  vi.stubGlobal("desktopAPI", {
    explorer: { rootInfo, listFiles, gitStatus, repos, gitLog, branchState, fileHistory, filePair },
    closeWindow: vi.fn(),
  });
});

async function renderWindow() {
  const { ExplorerWindow } = await import("./explorer-window");
  render(<ExplorerWindow context={context} />);
  // The tree is what proves `listFiles` has landed.
  await screen.findByText("src");
}

function openTab(kind: "file" | "diff", path: string) {
  act(() => {
    useExplorerTabs.getState().open({
      id: `${kind}:${path}`,
      kind,
      title: path,
      path,
    });
  });
}

/** Lets the pane's async load settle inside `act`, so it cannot land mid-teardown. */
async function flush() {
  await act(async () => {
    // A macrotask, not two microtasks: the panes chain `then` on several
    // awaited IPC calls, and the last of those lands after the microtask queue
    // drains.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Opens a tab and waits for its IPC to land; the panes all fetch on mount. */
async function openTabAndSettle(kind: "file" | "diff", path: string) {
  openTab(kind, path);
  await flush();
}

describe("ExplorerWindow panels", () => {
  it("does not reload the file tree when the rail switches to Git and back", async () => {
    await renderWindow();
    expect(listFiles).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: strings.git }));
    // The changes panel is mounted lazily: its first visit pays for its own
    // three requests, once.
    await vi.waitFor(() => expect(repos).toHaveBeenCalledTimes(1));
    expect(gitLog).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: strings.files }));
    expect(listFiles).toHaveBeenCalledTimes(1);
    // Two independent consumers of the status: the tree decoration and the
    // change list. Two calls total, and none of them repeats on a switch back.
    expect(gitStatus).toHaveBeenCalledTimes(2);
  });

  it("keeps the hidden panel's data instead of re-reading it", async () => {    await renderWindow();
    fireEvent.click(screen.getByRole("button", { name: strings.git }));
    await vi.waitFor(() => expect(gitLog).toHaveBeenCalledTimes(1));

    // Visiting Files again and returning to Git must not repeat the graph call.
    fireEvent.click(screen.getByRole("button", { name: strings.files }));
    fireEvent.click(screen.getByRole("button", { name: strings.git }));
    expect(gitLog).toHaveBeenCalledTimes(1);
    expect(repos).toHaveBeenCalledTimes(1);
  });

  it("opens the Problems view from the rail and from Ctrl+Shift+M", async () => {
    await renderWindow();
    fireEvent.click(screen.getByRole("button", { name: strings.problems }));
    expect(await screen.findByTestId("problems-panel")).toBeInTheDocument();
    expect(document.querySelector('[data-explorer-panel="problems"]')?.className ?? "").not.toContain(
      "hidden",
    );

    // Back to Files, then the keyboard route, so the second half proves the
    // shortcut rather than the click.
    fireEvent.click(screen.getByRole("button", { name: strings.files }));
    fireEvent.keyDown(window, { key: "m", ctrlKey: true, shiftKey: true });
    expect(document.querySelector('[data-explorer-panel="problems"]')?.className ?? "").not.toContain(
      "hidden",
    );
  });
});

describe("ExplorerWindow tabs", () => {
  it("keeps an open file mounted while another tab is active", async () => {
    await renderWindow();
    await openTabAndSettle("file", "one.ts");
    expect(await screen.findByTestId("viewer:one.ts")).toBeInTheDocument();

    await openTabAndSettle("file", "two.ts");
    // Both viewers exist; the inactive one is hidden, not unmounted. Before
    // this, `two.ts` mounting meant `one.ts` was gone and would be re-read on
    // return.
    expect(screen.getByTestId("viewer:one.ts")).toHaveAttribute("data-visible", "false");
    expect(screen.getByTestId("viewer:two.ts")).toHaveAttribute("data-visible", "true");
    expect(tabs.unmounts).not.toContain("one.ts");

    act(() => useExplorerTabs.getState().activate("file:one.ts"));
    expect(screen.getByTestId("viewer:one.ts")).toHaveAttribute("data-visible", "true");
    // Still exactly one mount of each: activation is a display change.
    expect(tabs.mounts.filter((path) => path === "one.ts" || path === "two.ts")).toEqual([
      "one.ts",
      "two.ts",
    ]);
    expect(tabs.unmounts).not.toContain("one.ts");
  });

  it("keeps a file and its diff alive at the same time", async () => {
    await renderWindow();
    await openTabAndSettle("file", "keep.ts");
    await openTabAndSettle("diff", "src/keep-diff.ts");
    expect(await screen.findByTestId("diff:src/keep-diff.ts")).toBeInTheDocument();

    // The file viewer survives a diff tab taking over.
    expect(screen.getByTestId("viewer:keep.ts")).toHaveAttribute("data-visible", "false");
    expect(tabs.unmounts).not.toContain("keep.ts");
    await flush();
  });
});

describe("ExplorerWindow tab menu", () => {
  it("locates the open file in the tree, expanding the way to it", async () => {
    await renderWindow();
    // Start in Git: the reveal has to switch the rail back to Files, otherwise
    // it would only scroll a panel nobody is looking at.
    fireEvent.click(screen.getByRole("button", { name: strings.git }));
    await openTabAndSettle("file", "src/c.ts");

    // The strip shows the file name only (VS Code's default label format), so
    // the tab is addressed by `c.ts` while its tooltip still carries the path.
    fireEvent.contextMenu(screen.getByRole("tab", { name: "c.ts" }), {
      clientX: 120,
      clientY: 40,
      button: 2,
    });
    const item = await screen.findByText(strings.revealInFiles);
    fireEvent.click(item);

    // `src` was closed, so the row only exists because the reveal opened it —
    // and it takes focus so the arrow keys continue from there.
    await vi.waitFor(() =>
      expect(document.querySelector('[data-tree-row][data-path="src/c.ts"]')).not.toBeNull(),
    );
    const row = document.querySelector('[data-tree-row][data-path="src/c.ts"]');
    expect(document.activeElement).toBe(row);
    expect(
      document.querySelector('[data-explorer-panel="files"]')?.className ?? "",
    ).not.toContain("hidden");
  });

  it("copies the absolute path through the main process", async () => {
    const absolutePath = vi.fn().mockResolvedValue({ ok: true, absolutePath: "/worktree/MUL-1/a.ts" });
    vi.stubGlobal("desktopAPI", {
      explorer: { rootInfo, listFiles, gitStatus, repos, gitLog, branchState, fileHistory, filePair, absolutePath },
      closeWindow: vi.fn(),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    await renderWindow();
    await openTabAndSettle("file", "a.ts");
    fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }), {
      clientX: 120,
      clientY: 40,
      button: 2,
    });
    fireEvent.click(await screen.findByText(strings.copyPath));

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("/worktree/MUL-1/a.ts"));
    expect(absolutePath).toHaveBeenCalledWith("worktree", "a.ts", { repoId: null });
  });

  it("copies every picked row, one absolute path per line, in the order shown", async () => {
    const absolutePath = vi.fn((_target: string, path: string) =>
      Promise.resolve({ ok: true, absolutePath: `/worktree/MUL-1/${path}` }),
    );
    vi.stubGlobal("desktopAPI", {
      explorer: {
        rootInfo,
        listFiles,
        gitStatus,
        repos,
        gitLog,
        branchState,
        fileHistory,
        filePair,
        absolutePath,
      },
      closeWindow: vi.fn(),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    await renderWindow();
    const row = (path: string) =>
      document.querySelector(`[data-tree-row][data-path="${path}"]`) as HTMLElement;

    // Ctrl-click *downwards* — b.ts before a.ts — so the assertion below cannot
    // be satisfied by click order.
    fireEvent.click(row("b.ts"), { ctrlKey: true });
    fireEvent.click(row("a.ts"), { ctrlKey: true });
    fireEvent.contextMenu(row("b.ts"), { clientX: 40, clientY: 20, button: 2 });
    fireEvent.click(await screen.findByText(`${strings.copySelectedPaths} (2)`));

    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("/worktree/MUL-1/a.ts\n/worktree/MUL-1/b.ts"),
    );
    // Both halves are resolved by the main process, which is what keeps a copy
    // inside the task directory — a batch is not a string join on the renderer.
    expect(absolutePath).toHaveBeenCalledWith("worktree", "a.ts", { repoId: "root" });
    expect(absolutePath).toHaveBeenCalledWith("worktree", "b.ts", { repoId: "root" });
  });
});

describe("ExplorerWindow external tabs", () => {
  const PRINT_GO = "/usr/local/go/src/fmt/print.go";

  /** There is no UI to open one yet — a symbol jump does — so the store is driven. */
  async function openExternalTab() {
    await renderWindow();
    act(() => {
      useExplorerTabs.getState().open({
        id: explorerTabId("external", PRINT_GO),
        kind: "external",
        title: "print.go",
        path: PRINT_GO,
        external: { origin: "stdlib" },
      });
    });
    return screen.getByRole("tab", { name: new RegExp("print\\.go") });
  }

  it("labels a standard library file and gives the viewer its absolute path", async () => {
    const tab = await openExternalTab();
    expect(tab.textContent).toContain(EXPLORER_STRINGS.en.externalStdlib);
    // The absolute path is the tab's identity and what the viewer reads.
    expect(tab.getAttribute("title")).toBe(PRINT_GO);
    expect(await screen.findByTestId(`viewer:${PRINT_GO}`)).toBeInTheDocument();
  });

  it("labels a module file with the dependency badge instead", async () => {
    await renderWindow();
    act(() => {
      useExplorerTabs.getState().open({
        id: explorerTabId("external", "/root/go/pkg/mod/example.com/dep@v1/x.go"),
        kind: "external",
        title: "x.go",
        path: "/root/go/pkg/mod/example.com/dep@v1/x.go",
        external: { origin: "module" },
      });
    });
    const tab = screen.getByRole("tab", { name: /x\.go/ });
    expect(tab.textContent).toContain(EXPLORER_STRINGS.en.externalModule);
    expect(tab.textContent).not.toContain(EXPLORER_STRINGS.en.externalStdlib);
  });

  it("offers copy-path but not the commands that need a task-relative path", async () => {
    const tab = await openExternalTab();
    fireEvent.contextMenu(tab, { clientX: 120, clientY: 40, button: 2 });

    const copy = await screen.findByText(EXPLORER_STRINGS.en.copyPath);
    expect(copy.closest("[role='menuitem']")?.getAttribute("aria-disabled")).not.toBe("true");
    // No row in the tree, no diff, and "show in file manager" would drop the
    // reader in the Go installation rather than in their task.
    for (const label of [
      EXPLORER_STRINGS.en.copyRelativePath,
      EXPLORER_STRINGS.en.revealInFiles,
      EXPLORER_STRINGS.en.showInFolder,
    ]) {
      const item = screen.getByText(label).closest("[role='menuitem']");
      expect(item?.getAttribute("aria-disabled") ?? "false", label).toBe("true");
    }
  });

  it("copies the absolute path without asking the main process to resolve it", async () => {
    const absolutePath = vi.fn();
    vi.stubGlobal("desktopAPI", {
      explorer: { rootInfo, listFiles, gitStatus, repos, gitLog, branchState, fileHistory, filePair, absolutePath },
      closeWindow: vi.fn(),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    const tab = await openExternalTab();
    fireEvent.contextMenu(tab, { clientX: 120, clientY: 40, button: 2 });
    fireEvent.click(await screen.findByText(EXPLORER_STRINGS.en.copyPath));

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(PRINT_GO));
    expect(absolutePath).not.toHaveBeenCalled();
  });
});

describe("ExplorerWindow navigation", () => {
  it("splits the editor on Ctrl+\\ and unsplits on a second press", async () => {
    await renderWindow();
    await openTabAndSettle("file", "split.ts");
    expect(screen.queryByRole("button", { name: strings.closeSplit })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
    expect(await screen.findByRole("button", { name: strings.closeSplit })).toBeInTheDocument();
    // The same file is now in two groups, so the viewer mounts twice.
    expect(tabs.mounts.filter((path) => path === "split.ts")).toHaveLength(2);

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
    expect(screen.queryByRole("button", { name: strings.closeSplit })).not.toBeInTheDocument();
    await flush();
  });

  it("walks back and forward with Alt+←/→", async () => {
    await renderWindow();
    await openTabAndSettle("file", "first.ts");
    await openTabAndSettle("file", "second.ts");
    expect(screen.getByTestId("viewer:second.ts")).toHaveAttribute("data-visible", "true");

    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    expect(screen.getByTestId("viewer:first.ts")).toHaveAttribute("data-visible", "true");

    // The forward branch survives the back step — that is the whole point of
    // not recording history walks as new visits.
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    expect(screen.getByTestId("viewer:second.ts")).toHaveAttribute("data-visible", "true");
    await flush();
  });

  it("cycles to the previously used tab on Ctrl+Tab", async () => {
    await renderWindow();
    await openTabAndSettle("file", "mru-one.ts");
    await openTabAndSettle("file", "mru-two.ts");

    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(screen.getByTestId("viewer:mru-one.ts")).toHaveAttribute("data-visible", "true");
    await flush();
  });

  it("marks a preview tab in italics and pins it on double click", async () => {
    await renderWindow();
    act(() => {
      useExplorerTabs.getState().open(
        { id: explorerTabId("file", "peek.ts"), kind: "file", title: "peek.ts", path: "peek.ts" },
        { preview: true },
      );
    });
    const tab = await screen.findByRole("tab", { name: "peek.ts" });
    expect(tab.querySelector(".italic")).not.toBeNull();

    fireEvent.doubleClick(tab);
    expect(useExplorerTabs.getState().tabs.find((item) => item.id === tab.id)?.preview).toBeUndefined();
    expect(tab.querySelector(".italic")).toBeNull();
    await flush();
  });

  it("closes preview tabs on Ctrl+K U and leaves the pinned ones alone", async () => {
    await renderWindow();
    await openTabAndSettle("file", "pinned.ts");
    act(() => {
      useExplorerTabs.getState().open(
        { id: explorerTabId("file", "transient.ts"), kind: "file", title: "transient.ts", path: "transient.ts" },
        { preview: true },
      );
    });
    await flush();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.keyDown(window, { key: "u" });

    const ids = useExplorerTabs.getState().tabs.map((item) => item.id);
    expect(ids).toContain("file:pinned.ts");
    expect(ids).not.toContain(explorerTabId("file", "transient.ts"));
    await flush();
  });
});

describe("ExplorerWindow timeline", () => {
  it("puts the timeline under the file tree in the sidebar", async () => {
    await renderWindow();
    await openTabAndSettle("file", "a.ts");

    const filesPanel = document.querySelector('[data-explorer-panel="files"]');
    expect(filesPanel).not.toBeNull();
    // Rendered in the sidebar, next to the tree it belongs to…
    expect(within(filesPanel as HTMLElement).getByText(strings.timeline)).toBeInTheDocument();

    // …and only while a file tab is active: a diff tab has its own history.
    await openTabAndSettle("diff", "src/c.ts");
    await screen.findByTestId("diff:src/c.ts");
    expect(within(filesPanel as HTMLElement).queryByText(strings.timeline)).not.toBeInTheDocument();
    await flush();
  });
});

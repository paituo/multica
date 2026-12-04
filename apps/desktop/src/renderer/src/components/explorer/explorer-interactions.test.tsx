import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExplorerCommit,
  ExplorerFileEntry,
  ExplorerRepoEntry,
} from "../../../../shared/explorer-api";
import { ChangesPanel } from "./changes-panel";
import { commitDate, commitTotals } from "./commit-list";
import { canDropInto } from "./entry-ops";
import { FileTree, type FileTreeActions } from "./file-tree";
import { EXPLORER_STRINGS } from "./strings";

// These drive the components the way a reader does — click a section header,
// type in the filter, hide untracked files — because the first version of this
// pane was correct in units and wrong when used: the badge said one thing, the
// list another, and a collapsed group could hide every match.

const strings = EXPLORER_STRINGS.en;

/** One `git status --porcelain` record, as the main process now sends it. */
function entry(path: string, x: string, y: string): ExplorerFileEntry {
  const untracked = x === "?" && y === "?";
  return {
    path,
    additions: 3,
    deletions: 1,
    status: untracked ? "??" : x.trim() || y.trim() || null,
    untracked,
    indexStatus: x,
    worktreeStatus: y,
  };
}

const staged = entry("src/staged.ts", "M", " ");
const unstaged = entry("src/edited.ts", " ", "M");
const both = entry("src/both.ts", "M", "M");
const untracked = entry("notes/new.md", "?", "?");

/**
 * The repository the panel lists. `root` is what the main process mints for a
 * directory that is itself a checkout; a task directory with the checkout one
 * level down gets one row per child instead, and the panel renders each of them
 * as its own section.
 */
const repo: ExplorerRepoEntry = {
  id: "root",
  label: "worktree",
  path: "/worktree/MUL-1",
  relativePath: "",
  isRoot: true,
  isRepo: true,
  branch: "main",
  pending: 4,
  initialized: true,
};

const gitStatus = vi.fn();
const gitLog = vi.fn();
const branchState = vi.fn();
const commitFiles = vi.fn();

/** A branch that has not left `origin/main` yet — the shape most cases want. */
function branchStateOf(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    branch: "main",
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    base: "abc1234",
    unpushed: [],
    pushedOnBranch: [],
    truncated: false,
    ...overrides,
  };
}

beforeEach(() => {
  gitStatus.mockReset();
  gitStatus.mockResolvedValue({
    ok: true,
    entries: [staged, unstaged, both, untracked],
    truncated: false,
    base: "abc1234",
    baseStrategy: "head",
  });
  gitLog.mockReset();
  gitLog.mockResolvedValue({ ok: true, commits: [], branch: "main", truncated: false });
  branchState.mockReset();
  branchState.mockResolvedValue(branchStateOf());
  commitFiles.mockReset();
  commitFiles.mockResolvedValue({ ok: true, files: [entry("src/in-commit.ts", "M", " ")] });
  // Only the channels this pane touches; the rest of the bridge is unused.
  vi.stubGlobal("desktopAPI", { explorer: { gitStatus, gitLog, branchState, commitFiles } });
});

function renderChangesPanel(onOpenDiff = vi.fn(), selectedPath: string | null = null) {
  render(
    <ChangesPanel
      target="worktree"
      repos={[repo]}
      pending={false}
      error={null}
      refreshToken={0}
      selected={selectedPath ? { repoId: repo.id, path: selectedPath } : null}
      onOpenDiff={onOpenDiff}
      onOpenCommitFile={vi.fn()}
      strings={strings}
    />,
  );
  return onOpenDiff;
}

describe("ChangesPanel", () => {
  it("splits staged work from worktree edits, with a count per group", async () => {
    renderChangesPanel();

    const stagedHeader = await screen.findByRole("button", { name: /staged changes/i });
    const changesHeader = screen.getByRole("button", { name: /^changes/i });

    // `both.ts` is edited on both sides of the index, so it appears in both.
    expect(stagedHeader).toHaveTextContent("2");
    expect(changesHeader).toHaveTextContent("3");
  });

  it("abbreviates an untracked file to U", async () => {
    renderChangesPanel();
    const row = await screen.findByTitle(/notes\/new\.md/);
    expect(within(row).getByText("U")).toBeInTheDocument();
  });

  it("gives a conflicted file its own group, marked ! instead of a status letter", async () => {
    // `UU`'s first letter is `U`, i.e. "untracked, new, green" — the reading
    // that lets a half-merged file be committed. The conflict group and the `!`
    // are what stop it.
    const clash = entry("src/clash.ts", "U", "U");
    gitStatus.mockResolvedValue({
      ok: true,
      entries: [staged, clash],
      truncated: false,
      base: "abc1234",
      baseStrategy: "head",
    });
    renderChangesPanel();

    const merge = await screen.findByRole("button", { name: new RegExp(strings.mergeChanges, "i") });
    expect(merge).toHaveTextContent("1");

    const row = screen.getByTitle(/src\/clash\.ts/);
    expect(within(row).getByText("!")).toBeInTheDocument();
    // It is not listed as ordinary work as well: one row, one group.
    expect(screen.getAllByTitle(/src\/clash\.ts/)).toHaveLength(1);
    expect(screen.getByRole("button", { name: /staged changes/i })).toHaveTextContent("1");
  });

  it("opens the diff of the row that was clicked, with the base and the side it was listed against", async () => {
    const onOpenDiff = renderChangesPanel();
    // `both.ts` is listed twice, once per group. The two rows are *not*
    // interchangeable: the staged row shows HEAD↔index, the unstaged one
    // HEAD↔disk. Sending the same side for both is what made the staged group
    // show worktree content.
    const rows = await screen.findAllByTitle("src/both.ts");
    expect(rows).toHaveLength(2);

    fireEvent.click(rows[0]);
    expect(onOpenDiff).toHaveBeenLastCalledWith(
      "root",
      expect.objectContaining({ path: "src/both.ts" }),
      "abc1234",
      "index",
    );

    fireEvent.click(rows[1]);
    expect(onOpenDiff).toHaveBeenLastCalledWith(
      "root",
      expect.objectContaining({ path: "src/both.ts" }),
      "abc1234",
      "worktree",
    );
  });

  it("hides a group's rows when its header is collapsed", async () => {
    renderChangesPanel();
    const header = await screen.findByRole("button", { name: /staged changes/i });
    expect(screen.getByTitle("src/staged.ts")).toBeInTheDocument();

    fireEvent.click(header);
    expect(screen.queryByTitle("src/staged.ts")).not.toBeInTheDocument();
    // The other group is untouched — collapse state is per group.
    expect(screen.getByTitle("src/edited.ts")).toBeInTheDocument();
  });

  it("filters both groups and re-counts them", async () => {
    renderChangesPanel();
    const input = await screen.findByRole("textbox", { name: strings.filterChanges });
    fireEvent.change(input, { target: { value: "BOTH" } });

    // Only `src/both.ts` survives, in both groups.
    expect(screen.getAllByTitle("src/both.ts")).toHaveLength(2);
    expect(screen.queryByTitle("notes/new.md")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /staged changes/i })).toHaveTextContent("1");
  });

  it("says so when the filter matches nothing, rather than claiming a clean tree", async () => {
    renderChangesPanel();
    const input = await screen.findByRole("textbox", { name: strings.filterChanges });
    fireEvent.change(input, { target: { value: "no-such-file" } });

    expect(await screen.findByText(strings.filterNoMatch)).toBeInTheDocument();
    expect(screen.queryByText(strings.noChanges)).not.toBeInTheDocument();
  });

  it("drops untracked files when the eye is switched off", async () => {
    renderChangesPanel();
    expect(await screen.findByTitle(/notes\/new\.md/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: strings.showUntracked }));

    await waitFor(() => expect(screen.queryByTitle(/notes\/new\.md/)).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /^changes/i })).toHaveTextContent("2");
  });

  it("keeps the open diff's row highlighted, and only that row", async () => {
    renderChangesPanel(vi.fn(), "src/edited.ts");

    expect(await screen.findByTitle("src/edited.ts")).toHaveAttribute("aria-current", "true");
    // Every other row — including the same file listed in the other group —
    // stays unmarked, otherwise the highlight says "something is open" instead
    // of "this is what is open".
    expect(screen.getAllByTitle("src/both.ts")[0]).not.toHaveAttribute("aria-current");
    expect(screen.getByTitle("src/staged.ts")).not.toHaveAttribute("aria-current");
  });
});

/**
 * The three-way split: edits, commits that never left the machine, commits that
 * did leave it but exist only on this branch, then older history.
 */
describe("ChangesPanel commit sections", () => {
  const commit = (hash: string, subject: string): ExplorerCommit => ({
    hash,
    shortHash: hash.slice(0, 7),
    subject,
    author: "Ada",
    date: "2026-12-01T10:00:00Z",
    refs: [],
    parents: ["0000000"],
  });

  const unpushedCommit = commit("aaa1111", "local work");
  const pushedCommit = commit("bbb2222", "already pushed");

  /** DOM order, which is the only thing that answers "which section is first". */
  function precedes(first: HTMLElement, second: HTMLElement): boolean {
    return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  it("orders the sections as changes → unpushed → pushed → graph", async () => {
    branchState.mockResolvedValue(
      branchStateOf({ ahead: 1, unpushed: [unpushedCommit], pushedOnBranch: [pushedCommit] }),
    );
    renderChangesPanel();

    const changes = await screen.findByRole("button", { name: /^changes/i });
    const unpushed = screen.getByRole("button", { name: /unpushed commits/i });
    const pushed = screen.getByRole("button", { name: /^pushed commits/i });
    const graph = screen.getByRole("button", { name: /^graph/i });

    expect(precedes(changes, unpushed)).toBe(true);
    expect(precedes(unpushed, pushed)).toBe(true);
    expect(precedes(pushed, graph)).toBe(true);
  });

  it("counts each group in its header", async () => {
    branchState.mockResolvedValue(
      branchStateOf({ ahead: 2, behind: 3, unpushed: [unpushedCommit], pushedOnBranch: [pushedCommit] }),
    );
    renderChangesPanel();

    // The count is the real number even when the list below it was capped.
    const unpushed = await screen.findByRole("button", { name: /unpushed commits/i });
    expect(unpushed).toHaveTextContent("(2)");
    // Behind is shown next to ahead, because "2 unpushed" alone hides that the
    // upstream has moved on.
    expect(unpushed).toHaveTextContent("↓3");
  });

  it("opens a commit's files from the unpushed section", async () => {
    branchState.mockResolvedValue(branchStateOf({ ahead: 1, unpushed: [unpushedCommit] }));
    renderChangesPanel();

    fireEvent.click(await screen.findByTitle(/aaa1111/));
    // A path that exists only in the commit, so the assertion cannot be
    // satisfied by the change list above it.
    expect(await screen.findByTitle("src/in-commit.ts")).toBeInTheDocument();
    expect(commitFiles).toHaveBeenCalledWith("worktree", "aaa1111", { repoId: "root" });
  });

  it("shows a commit's author, date, parents and totals above its files", async () => {
    // The collapsed row has room for the subject and a relative time only; the
    // five facts a reader opens a commit for have nowhere else to live.
    branchState.mockResolvedValue(branchStateOf({ ahead: 1, unpushed: [unpushedCommit] }));
    commitFiles.mockResolvedValue({
      ok: true,
      files: [entry("src/a.ts", "M", " "), entry("src/b.ts", "M", " ")],
    });
    renderChangesPanel();

    fireEvent.click(await screen.findByTitle(/aaa1111/));
    const details = await screen.findAllByText("src/a.ts");
    expect(details.length).toBeGreaterThan(0);

    const block = document.querySelector('[data-commit-details="aaa1111"]');
    expect(block).not.toBeNull();
    // Author, the abbreviated parents, the file count, and the summed ±.
    // Each `entry()` above is +3 −1, so two files are +6 −2.
    expect(block).toHaveTextContent("Ada");
    expect(block).toHaveTextContent("0000000");
    expect(block).toHaveTextContent("2");
    expect(block).toHaveTextContent("+6");
    expect(block).toHaveTextContent("−2");
    // The absolute date, not the relative one the row already shows.
    expect(block).toHaveTextContent("2026");
  });

  it("sums a commit's totals without inventing zeros for binary files", () => {
    // A binary or mode-only change has `null` line counts; counting them as 0
    // would be a number the repository never claimed.
    expect(
      commitTotals([
        { path: "a.png", additions: null, deletions: null, status: "M" },
        { path: "b.ts", additions: 4, deletions: 2, status: "M" },
      ]),
    ).toEqual({ files: 2, additions: 4, deletions: 2 });
    expect(commitTotals([])).toEqual({ files: 0, additions: 0, deletions: 0 });
  });

  it("leaves an unparseable date empty rather than printing Invalid Date", () => {
    expect(commitDate("not-a-date", "en")).toBe("");
    expect(commitDate("2026-12-01T10:00:00Z", "en")).toContain("2026");
  });

  it("collapses one section without touching the other", async () => {
    branchState.mockResolvedValue(
      branchStateOf({ ahead: 1, unpushed: [unpushedCommit], pushedOnBranch: [pushedCommit] }),
    );
    renderChangesPanel();

    fireEvent.click(await screen.findByRole("button", { name: /unpushed commits/i }));
    expect(screen.queryByTitle(/aaa1111/)).not.toBeInTheDocument();
    expect(screen.getByTitle(/bbb2222/)).toBeInTheDocument();
  });

  it("says the branch has no upstream instead of pretending nothing was pushed", async () => {
    branchState.mockResolvedValue(
      branchStateOf({ upstream: null, base: null, ahead: 1, unpushed: [unpushedCommit] }),
    );
    renderChangesPanel();

    // Once in the unpushed header (it has no ↑/↓ to report) and once where the
    // pushed list would be — both say the same thing, which is the truth.
    expect(await screen.findAllByText(strings.noUpstream)).toHaveLength(2);
    expect(screen.queryByText(strings.noPushed)).not.toBeInTheDocument();
  });

  it("keeps a detached HEAD out of the branch sections entirely", async () => {
    branchState.mockResolvedValue(branchStateOf({ branch: null, upstream: null, base: null }));
    renderChangesPanel();

    // The changes list still renders; the two commit sections simply do not
    // exist, because "ahead of what" has no answer here.
    expect(await screen.findByRole("button", { name: /^changes/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /unpushed commits/i })).not.toBeInTheDocument();
  });
});

describe("FileTree", () => {
  const files = ["src/app.ts", "src/deep/util.ts", "README.md"];
  const decorations = new Map([
    ["src/app.ts", { status: "M", untracked: false }],
    ["README.md", { status: "??", untracked: true }],
  ]);

  function renderTree(expanded: ReadonlySet<string> = new Set(), reveal: { path: string; seq: number } | null = null) {
    const onToggle = vi.fn();
    const onOpen = vi.fn();
    render(
      <FileTree
        files={files}
        selectedPath="src/app.ts"
        filter=""
        expanded={expanded}
        reveal={reveal}
        onToggle={onToggle}
        decorations={decorations}
        onOpen={onOpen}
        strings={strings}
      />,
    );
    return { onToggle, onOpen };
  }

  it("marks changed files with their git letter", () => {
    renderTree(new Set(["src", "src/deep"]));
    expect(screen.getByTitle("src/app.ts")).toHaveTextContent("M");
    expect(screen.getByTitle("README.md")).toHaveTextContent("U");
    // A clean file gets no letter at all.
    expect(screen.getByTitle("src/deep/util.ts")).not.toHaveTextContent(/[MAU]/);
  });

  it("keeps directories closed until the caller expands them", () => {
    const { onToggle } = renderTree();
    expect(screen.queryByTitle("src/app.ts")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle("src"));
    expect(onToggle).toHaveBeenCalledWith("src");
  });

  it("opens a file rather than toggling it, and asks for a preview tab", () => {
    const { onOpen } = renderTree(new Set(["src"]));
    fireEvent.click(screen.getByTitle("src/app.ts"));
    // A single click is a glance: VS Code opens it in the one preview tab.
    expect(onOpen).toHaveBeenCalledWith("src/app.ts", { preview: true });
  });

  it("asks for a permanent tab on double click", () => {
    const { onOpen } = renderTree(new Set(["src"]));
    const row = screen.getByTitle("src/app.ts");
    fireEvent.click(row);
    fireEvent.doubleClick(row);
    // The second gesture pins the tab instead of opening a second one, which is
    // why both clicks report the same path with different intents.
    expect(onOpen).toHaveBeenLastCalledWith("src/app.ts", { preview: false });
  });

  it("moves focus to the revealed row, so the reader can arrow away from it", () => {
    renderTree(new Set(["src", "src/deep"]), { path: "src/deep/util.ts", seq: 1 });
    expect(document.activeElement).toBe(screen.getByTitle("src/deep/util.ts"));
  });

  it("ignores a reveal whose row is not rendered yet, then lands when it is", () => {
    // The first render has `src` open but not `src/deep`: the row does not
    // exist, so nothing may be focused — and the same request must still work
    // once the caller has opened the rest of the path.
    const { rerender } = render(
      <FileTree
        files={files}
        selectedPath="src/app.ts"
        filter=""
        expanded={new Set(["src"])}
        reveal={{ path: "src/deep/util.ts", seq: 1 }}
        onToggle={vi.fn()}
        decorations={decorations}
        onOpen={vi.fn()}
        strings={strings}
      />,
    );
    expect(screen.queryByTitle("src/deep/util.ts")).not.toBeInTheDocument();

    rerender(
      <FileTree
        files={files}
        selectedPath="src/app.ts"
        filter=""
        expanded={new Set(["src", "src/deep"])}
        reveal={{ path: "src/deep/util.ts", seq: 1 }}
        onToggle={vi.fn()}
        decorations={decorations}
        onOpen={vi.fn()}
        strings={strings}
      />,
    );
    expect(document.activeElement).toBe(screen.getByTitle("src/deep/util.ts"));
  });

  it("walks the visible rows with the arrow keys", () => {
    renderTree(new Set(["src", "src/deep"]));
    const tree = screen.getByRole("group", { name: strings.files });

    // Nothing focused yet: the first arrow press lands on the first row.
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTitle("src"));

    // DOM order is display order: `src`, `src/deep`, `src/deep/util.ts`, …
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTitle("src/deep"));

    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTitle("src/deep/util.ts"));

    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByTitle("src"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTitle("README.md"));
  });

  it("folds and unfolds a directory with left and right", () => {
    const { onToggle } = renderTree();
    const tree = screen.getByRole("group", { name: strings.files });

    fireEvent.keyDown(tree, { key: "ArrowDown" });
    // Collapsed directory: right opens it instead of moving.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(onToggle).toHaveBeenCalledWith("src");
  });

  it("steps into an open directory with right", () => {
    renderTree(new Set(["src"]));
    const tree = screen.getByRole("group", { name: strings.files });

    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    // Already open, so right moves to the first child rather than re-toggling.
    // Directories sort first, so that child is `src/deep`, not `src/app.ts`.
    expect(document.activeElement).toBe(screen.getByTitle("src/deep"));
  });

  it("walks back out of a directory with left", () => {
    const { onToggle } = renderTree(new Set(["src", "src/deep"]));
    const tree = screen.getByRole("group", { name: strings.files });

    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTitle("src/deep/util.ts"));

    // A file has nothing to collapse, so left climbs to its directory.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByTitle("src/deep"));

    // On an open directory, left collapses it.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(onToggle).toHaveBeenCalledWith("src/deep");
  });
});

/**
 * Ordering, glyphs and the three selection gestures.
 *
 * These are the parts of the tree a reader notices but a screenshot cannot
 * check: which row is on top, whether a Ctrl-click quietly opened a file, and
 * whether the clipboard copy came out in the order shown.
 */
describe("FileTree order, icons and selection", () => {
  // Chosen so that name order and type order differ in every position, and so
  // that the extensionless name and the `.md` land on opposite ends.
  const files = ["src/app.ts", "src/app.go", "src/README.md", "src/Makefile"];
  const expanded = new Set(["src"]);

  /** Rows in display order — the only honest answer to "what is on top". */
  function rowPaths(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll<HTMLElement>("[data-tree-row]")).map(
      (row) => row.dataset.path ?? "",
    );
  }

  function renderTree(
    options: {
      sortMode?: "name" | "type";
      actions?: FileTreeActions;
    } = {},
  ) {
    const onToggle = vi.fn();
    const onOpen = vi.fn();
    const utils = render(
      <FileTree
        files={files}
        selectedPath={null}
        filter=""
        expanded={expanded}
        sortMode={options.sortMode}
        onToggle={onToggle}
        actions={options.actions}
        onOpen={onOpen}
        strings={strings}
      />,
    );
    return { ...utils, onToggle, onOpen };
  }

  it("orders a folder by name by default", () => {
    const { container } = renderTree();
    // Case is a tertiary difference in ICU collation, so the lowercase names
    // come first: app.go, app.ts, Makefile, README.md.
    expect(rowPaths(container)).toEqual([
      "src",
      "src/app.go",
      "src/app.ts",
      "src/Makefile",
      "src/README.md",
    ]);
  });

  it("regroups the same folder by extension when asked", () => {
    const { container } = renderTree({ sortMode: "type" });
    // Extensionless first, then go, md, ts — which is the point of the mode:
    // the two files of the same kind end up adjacent.
    expect(rowPaths(container)).toEqual([
      "src",
      "src/Makefile",
      "src/app.go",
      "src/README.md",
      "src/app.ts",
    ]);
  });

  it("gives each file the glyph for its type, not a generic page", () => {
    const { container } = renderTree();
    const iconOf = (path: string) =>
      container.querySelector(`[data-path="${path}"] svg`)?.getAttribute("class") ?? "";

    // `text-sky-500` is the code tint and `text-blue-400` the Markdown one;
    // asserting on the class is the only way to tell two 14 px glyphs apart
    // from a test.
    expect(iconOf("src/app.ts")).toContain("text-sky-500");
    expect(iconOf("src/README.md")).toContain("text-blue-400");
  });

  it("selects one row on a plain click and still opens it", () => {
    const { container, onOpen } = renderTree();
    fireEvent.click(container.querySelector('[data-path="src/app.go"]')!);

    expect(onOpen).toHaveBeenCalledWith("src/app.go", { preview: true });
    expect(container.querySelector('[data-path="src/app.go"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("adds a row with Ctrl-click and does not open it", () => {
    // The distinction matters: picking rows to copy is not a request to read
    // four files, and every Ctrl-click opening a preview tab would make a
    // multi-row copy impossible.
    const { container, onOpen } = renderTree();
    fireEvent.click(container.querySelector('[data-path="src/app.go"]')!, { ctrlKey: true });
    fireEvent.click(container.querySelector('[data-path="src/README.md"]')!, { ctrlKey: true });

    expect(onOpen).not.toHaveBeenCalled();
    const selected = Array.from(container.querySelectorAll('[aria-selected="true"]')).map(
      (row) => (row as HTMLElement).dataset.path,
    );
    expect(selected).toEqual(["src/app.go", "src/README.md"]);
  });

  it("takes a row back out with a second Ctrl-click", () => {
    const { container } = renderTree();
    const row = container.querySelector('[data-path="src/app.go"]')!;
    fireEvent.click(row, { ctrlKey: true });
    fireEvent.click(row, { ctrlKey: true });
    expect(row).toHaveAttribute("aria-selected", "false");
  });

  it("selects the range from the last clicked row on Shift-click", () => {
    const { container, onOpen } = renderTree();
    // Plain click first: it sets the anchor *and* opens the file.
    fireEvent.click(container.querySelector('[data-path="src/app.go"]')!);
    onOpen.mockClear();

    fireEvent.click(container.querySelector('[data-path="src/README.md"]')!, { shiftKey: true });

    expect(onOpen).not.toHaveBeenCalled();
    const selected = Array.from(container.querySelectorAll('[aria-selected="true"]')).map(
      (row) => (row as HTMLElement).dataset.path,
    );
    // Name order between the two ends, inclusive: app.go, app.ts, Makefile,
    // README.md — the folder row `src` is outside the range.
    expect(selected).toEqual([
      "src/app.go",
      "src/app.ts",
      "src/Makefile",
      "src/README.md",
    ]);
  });

  it("offers a batch copy on a row that is part of a multi-row selection", async () => {
    const onCopyPaths = vi.fn();
    const actions: FileTreeActions = {
      onOpen: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onShowInFolder: vi.fn(),
      onCopyPaths,
    };
    const { container } = renderTree({ actions });

    fireEvent.click(container.querySelector('[data-path="src/app.ts"]')!, { ctrlKey: true });
    fireEvent.click(container.querySelector('[data-path="src/README.md"]')!, { ctrlKey: true });
    fireEvent.contextMenu(container.querySelector('[data-path="src/app.ts"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    fireEvent.click(await screen.findByText(`${strings.copySelectedPaths} (2)`));

    // Display order, not click order: the reader checks the result against the
    // tree, and `README.md` was clicked second but sits last.
    expect(onCopyPaths).toHaveBeenCalledWith(["src/app.ts", "src/README.md"]);
  });

  it("keeps the single-row menu when only one row is picked", async () => {
    const actions: FileTreeActions = {
      onOpen: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onShowInFolder: vi.fn(),
      onCopyPaths: vi.fn(),
    };
    const { container } = renderTree({ actions });

    fireEvent.contextMenu(container.querySelector('[data-path="src/app.ts"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    // Nothing has been picked in the tree itself, so the batch command must not
    // appear — a menu item for "1 selected" would only be a longer way to say
    // "Copy path".
    expect(await screen.findByText(strings.copyPath)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(strings.copySelectedPaths))).not.toBeInTheDocument();
  });
});

/**
 * The write-shaped commands: create, rename, delete and drag-to-move.
 *
 * Only the wiring is asserted here — which directory a menu item names, which
 * source path a drop carries, and which drops are refused. The IPC calls
 * themselves are covered by `explorer-ipc.test.ts` against a real repository,
 * and the path arithmetic by `entry-ops.test.ts`.
 */
describe("FileTree write commands", () => {
  const files = ["src/app.ts", "src/deep/util.ts", "README.md"];

  function makeActions() {
    return {
      onOpen: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onShowInFolder: vi.fn(),
      onNewEntry: vi.fn(),
      onRenameEntry: vi.fn(),
      onDeleteEntry: vi.fn(),
      onMoveEntry: vi.fn(),
    };
  }

  function renderTree(actions: ReturnType<typeof makeActions>) {
    const utils = render(
      <FileTree
        files={files}
        selectedPath={null}
        filter=""
        expanded={new Set(["src", "src/deep"])}
        onToggle={vi.fn()}
        actions={actions as FileTreeActions}
        onOpen={vi.fn()}
        strings={strings}
      />,
    );
    return utils;
  }

  /** A stand-in for `DataTransfer`, which jsdom does not implement. */
  function transfer() {
    const data = new Map<string, string>();
    return {
      data,
      api: {
        setData: (key: string, value: string) => data.set(key, value),
        getData: (key: string) => data.get(key) ?? "",
        effectAllowed: "none",
        dropEffect: "none",
      },
    };
  }

  it("scopes 'new file' to the row's own directory", async () => {
    const actions = makeActions();
    const { container } = renderTree(actions);

    // A file row creates beside itself…
    fireEvent.contextMenu(container.querySelector('[data-path="src/app.ts"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    fireEvent.click(await screen.findByText(strings.newFile));
    expect(actions.onNewEntry).toHaveBeenCalledWith("src", "file");
  });

  it("scopes 'new folder' to a folder row itself", async () => {
    const actions = makeActions();
    const { container } = renderTree(actions);

    fireEvent.contextMenu(container.querySelector('[data-path="src/deep"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    fireEvent.click(await screen.findByText(strings.newFolder));
    expect(actions.onNewEntry).toHaveBeenCalledWith("src/deep", "directory");
  });

  it("offers rename and delete on a folder row, which has no 'open' command", async () => {
    const actions = makeActions();
    const { container } = renderTree(actions);

    fireEvent.contextMenu(container.querySelector('[data-path="src/deep"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    // A folder row used to have no menu at all; "new file in this folder" is
    // the reason it has one now.
    expect(screen.queryByText(strings.openFile)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByText(strings.renameEntry));
    expect(actions.onRenameEntry).toHaveBeenCalledWith("src/deep");
  });

  it("reports whether a delete targets a directory", async () => {
    const actions = makeActions();
    const { container } = renderTree(actions);

    fireEvent.contextMenu(container.querySelector('[data-path="src/deep"]')!, {
      clientX: 40,
      clientY: 20,
      button: 2,
    });
    fireEvent.click(await screen.findByText(strings.deleteEntry));
    // The confirmation copy differs for a folder, so the flag has to travel.
    expect(actions.onDeleteEntry).toHaveBeenCalledWith("src/deep", true);
  });

  it("puts the dragged path on the transfer", () => {
    const actions = makeActions();
    const { container } = renderTree(actions);
    const { data, api } = transfer();

    fireEvent.dragStart(container.querySelector('[data-path="src/app.ts"]')!, {
      dataTransfer: api,
    });
    expect(data.get("application/x-multica-path")).toBe("src/app.ts");
    expect(api.effectAllowed).toBe("move");
  });

  it("accepts a drop on a folder and reports the destination", () => {
    const actions = makeActions();
    const { container } = renderTree(actions);
    const { api } = transfer();
    api.setData("application/x-multica-path", "README.md");

    const folder = container.querySelector('[data-path="src/deep"]')!;
    // `fireEvent` returns false when the handler called `preventDefault` — that
    // is the browser's own "this is a valid drop target" signal.
    expect(fireEvent.dragOver(folder, { dataTransfer: api })).toBe(false);
    expect(fireEvent.drop(folder, { dataTransfer: api })).toBe(false);
    expect(actions.onMoveEntry).toHaveBeenCalledWith("README.md", "src/deep");
  });

  it("refuses a drop that would not move anything or would move a folder into itself", () => {
    const actions = makeActions();
    const { container } = renderTree(actions);
    const { api } = transfer();

    // `src/deep/util.ts` is already in `src/deep`: a no-op, not a move.
    api.setData("application/x-multica-path", "src/deep/util.ts");
    const folder = container.querySelector('[data-path="src/deep"]')!;
    expect(fireEvent.dragOver(folder, { dataTransfer: api })).toBe(true);
    expect(fireEvent.drop(folder, { dataTransfer: api })).toBe(true);
    expect(actions.onMoveEntry).not.toHaveBeenCalled();

    // A folder cannot be dropped into its own descendant.
    expect(canDropInto("src", "src/deep")).toBe(false);
  });

  it("only makes rows draggable when a move command is wired", () => {
    const withoutMove: FileTreeActions = {
      onOpen: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onShowInFolder: vi.fn(),
    };
    const { container } = render(
      <FileTree
        files={files}
        selectedPath={null}
        filter=""
        expanded={new Set(["src"])}
        onToggle={vi.fn()}
        actions={withoutMove}
        onOpen={vi.fn()}
        strings={strings}
      />,
    );
    // In a read-only window a drag would only ever end in a cancelled drop.
    const row = container.querySelector('[data-path="src/app.ts"]')!;
    expect(row).toHaveAttribute("draggable", "false");
  });
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExplorerRepoEntry,
  ExplorerSearchProgress,
  ExplorerSearchResult,
} from "../../../../shared/explorer-api";
import { SearchPanel } from "./search-panel";
import { EXPLORER_STRINGS } from "./strings";

const strings = EXPLORER_STRINGS.en;

const repo: ExplorerRepoEntry = {
  id: "root",
  label: "worktree",
  path: "/worktree/MUL-1",
  relativePath: "",
  isRoot: true,
  isRepo: true,
  branch: "main",
  pending: 0,
  initialized: true,
};

const found: ExplorerSearchResult = {
  files: [
    {
      path: "src/app.ts",
      totalMatches: 1,
      matches: [{ line: 3, column: 14, length: 6, preview: "export const value = 1;" }],
    },
  ],
  scanned: 12,
  engine: "ripgrep",
  cancelled: false,
  truncated: false,
  limitHit: null,
};

const search = vi.fn();
const cancelSearch = vi.fn();
/** The listener the panel registers for progress ticks. */
let onTick: ((progress: ExplorerSearchProgress) => void) | null = null;

beforeEach(() => {
  window.localStorage.clear();
  search.mockReset();
  search.mockResolvedValue({ ok: true, ...found });
  cancelSearch.mockReset();
  cancelSearch.mockResolvedValue({ ok: true, cancelled: true });
  onTick = null;
  vi.stubGlobal("desktopAPI", {
    explorer: {
      search,
      cancelSearch,
      onSearchProgress: (listener: (progress: ExplorerSearchProgress) => void) => {
        onTick = listener;
        return () => {
          onTick = null;
        };
      },
    },
  });
});

function renderPanel(onOpenMatch = vi.fn(), selection: { repoId: string; path: string } | null = null) {
  const view = render(
    <SearchPanel
      target="worktree"
      repos={[repo]}
      pending={false}
      error={null}
      selection={selection}
      onOpenMatch={onOpenMatch}
      strings={strings}
    />,
  );
  return { onOpenMatch, container: view.container };
}

/** Paths of the file rows currently rendered, in document order. */
function renderedPaths(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("button[title]"))
    .map((node) => node.getAttribute("title") ?? "")
    .filter((title) => /^(src|lib|z)\//.test(title) || /^[a-z]+\.ts$/.test(title));
}

describe("SearchPanel", () => {
  it("searches as the reader types and lists the hits by file", async () => {
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });

    await waitFor(() => expect(search).toHaveBeenCalled());

    const [target, query, options] = search.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(target).toBe("worktree");
    expect(query).toBe("value");
    expect(options).toMatchObject({ repoId: "root", matchCase: false, wholeWord: false, regex: false });
    // A request id is minted so progress and cancel can be correlated.
    expect(typeof options.requestId).toBe("string");

    // File row plus its matching line, and the summary above them. The line is
    // split around the highlighted hit, so the assertion is on the marker and
    // the line number rather than on one contiguous string.
    expect(await screen.findByText("src/app.ts")).toBeTruthy();
    expect(screen.getByText("1 results · 1 files")).toBeTruthy();
    // Scoped to the marker: the same term now also appears in the history list.
    expect(screen.getByText("value", { selector: "mark" }).tagName).toBe("MARK");
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("opens the hit at its line and column", async () => {
    const { onOpenMatch } = renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    const row = await screen.findByTitle("3: export const value = 1;");
    fireEvent.click(row);

    expect(onOpenMatch).toHaveBeenCalledWith("root", "src/app.ts", 3, 14);
  });

  it("re-runs the search when a pattern switch flips", async () => {
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "Value" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByLabelText(strings.searchMatchCase));
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));

    expect((search.mock.calls[1]?.[2] as { matchCase: boolean }).matchCase).toBe(true);
  });

  it("says so when nothing matches", async () => {
    search.mockResolvedValue({
      ok: true,
      files: [],
      scanned: 5,
      engine: "ripgrep",
      cancelled: false,
      truncated: false,
      limitHit: null,
    });
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "zzz" } });
    expect(await screen.findByText(strings.searchNoResults)).toBeTruthy();
  });

  it("reports an invalid pattern instead of an empty result", async () => {
    search.mockResolvedValue({ ok: false, reason: "invalid-query" });
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "([" } });
    expect(await screen.findByText(strings.searchInvalidQuery)).toBeTruthy();
  });

  it("renders a file the moment its batch arrives, before the search ends", async () => {
    // The response stays pending for the whole test: everything on screen here
    // came from the stream, which is the point of the progress channel.
    let release: (value: unknown) => void = () => {};
    search.mockReturnValue(new Promise((resolve) => (release = resolve)));

    const { container } = renderPanel();
    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    await waitFor(() => expect(search).toHaveBeenCalled());

    const requestId = (search.mock.calls[0]?.[2] as { requestId: string }).requestId;
    expect(onTick).not.toBeNull();
    onTick?.({
      requestId,
      files: 1,
      matches: 2,
      scanned: 0,
      elapsedMs: 40,
      batch: [
        {
          path: "src/early.ts",
          totalMatches: 2,
          matches: [{ line: 1, column: 1, length: 5, preview: "early hit" }],
        },
      ],
      done: false,
    });

    // The row and the live counters are up while the promise is still open.
    expect(await screen.findByText("src/early.ts")).toBeTruthy();
    expect(screen.getByText(/files matched/)).toBeTruthy();
    expect(renderedPaths(container)).toContain("src/early.ts");

    release({ ok: true, ...found });
  });

  it("stops the run when cancel is clicked", async () => {
    search.mockReturnValue(new Promise(() => {}));
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    await waitFor(() => expect(search).toHaveBeenCalled());

    fireEvent.click(screen.getByLabelText(strings.searchCancel));

    expect(cancelSearch).toHaveBeenCalledTimes(1);
    expect(cancelSearch.mock.calls[0]?.[0]).toBe(
      (search.mock.calls[0]?.[2] as { requestId: string }).requestId,
    );
  });

  it("cancels a superseded search instead of leaving it running", async () => {
    search.mockReturnValue(new Promise(() => {}));
    renderPanel();

    const box = screen.getByLabelText(strings.search);
    fireEvent.change(box, { target: { value: "first" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    const firstId = (search.mock.calls[0]?.[2] as { requestId: string }).requestId;

    fireEvent.change(box, { target: { value: "second" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));

    expect(cancelSearch).toHaveBeenCalledWith(firstId);
  });

  it("offers a term that was searched before, newest first", async () => {
    search.mockReturnValue(new Promise(() => {}));
    renderPanel();

    const box = screen.getByLabelText(strings.search);
    fireEvent.change(box, { target: { value: "alpha" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));

    // Clearing the box and focusing it again is what VS Code does to show the
    // list; the term just searched must be in it.
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.focus(box);

    const list = await screen.findByRole("listbox", { name: strings.searchHistory });
    expect(list.textContent).toContain("alpha");
  });

  it("picks a suggestion with the arrow keys and Enter", async () => {
    search.mockReturnValue(new Promise(() => {}));
    renderPanel();

    const box = screen.getByLabelText(strings.search);
    fireEvent.change(box, { target: { value: "alpha" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.focus(box);

    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect((box as HTMLInputElement).value).toBe("alpha"));
    // Re-running the restored term is the search the reader asked for.
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  });

  it("scopes the search to the selected file only when asked", async () => {
    search.mockResolvedValue({ ok: true, ...found });
    const selection = { repoId: "root", path: "src/app.ts" };
    renderPanel(vi.fn(), selection);

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect((search.mock.calls[0]?.[2] as { files?: string[] }).files).toBeUndefined();

    fireEvent.click(screen.getByLabelText(strings.searchScopeAll));
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
    expect((search.mock.calls[1]?.[2] as { files?: string[] }).files).toEqual(["src/app.ts"]);
  });

  it("refuses the scope switch when no file is selected", () => {
    renderPanel(vi.fn(), null);
    const toggle = screen.getByLabelText(strings.searchScopeAll) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("title")).toBe(strings.searchScopeEmpty);
  });

  it("re-orders a result set by match count", async () => {
    search.mockResolvedValue({
      ok: true,
      files: [
        {
          path: "src/a.ts",
          totalMatches: 1,
          matches: [{ line: 1, column: 1, length: 1, preview: "a" }],
        },
        {
          path: "src/z.ts",
          totalMatches: 7,
          matches: [{ line: 1, column: 1, length: 1, preview: "z" }],
        },
      ],
      scanned: 2,
      engine: "ripgrep",
      cancelled: false,
      truncated: false,
      limitHit: null,
    });
    const { container } = renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "x" } });
    await screen.findByText("src/a.ts");
    expect(renderedPaths(container)).toEqual(["src/a.ts", "src/z.ts"]);

    fireEvent.click(screen.getByLabelText(strings.searchSortByPath));
    await waitFor(() => expect(renderedPaths(container)).toEqual(["src/z.ts", "src/a.ts"]));
  });

  it("says when the fallback scanner was used instead of ripgrep", async () => {
    search.mockResolvedValue({ ok: true, ...found, engine: "node" });
    renderPanel();

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    expect(await screen.findByText(strings.searchRipgrepOff)).toBeTruthy();
  });
});

describe("SearchPanel replace", () => {
  const readFile = vi.fn();
  const writeFile = vi.fn();
  /** What the "disk" holds when the plan is computed. */
  const disk = new Map<string, string>();

  /** A hit that carries the matched span, which is what makes it verifiable. */
  const located: ExplorerSearchResult = {
    files: [
      {
        path: "src/app.ts",
        totalMatches: 1,
        matches: [
          {
            line: 1,
            column: 14,
            length: 5,
            preview: "export const value = 1;",
            text: "value",
          },
        ],
      },
    ],
    scanned: 1,
    engine: "ripgrep",
    cancelled: false,
    truncated: false,
    limitHit: null,
  };

  beforeEach(() => {
    disk.clear();
    readFile.mockReset();
    writeFile.mockReset();
    readFile.mockImplementation(async (_target: string, path: string) =>
      disk.has(path)
        ? { ok: true, content: { kind: "text", text: disk.get(path) as string } }
        : { ok: false, reason: "not-found" },
    );
    writeFile.mockImplementation(async (_target: string, path: string, text: string) => {
      disk.set(path, text);
      return { ok: true };
    });
    search.mockResolvedValue({ ok: true, ...located });
    vi.stubGlobal("desktopAPI", {
      explorer: {
        search,
        cancelSearch,
        readFile,
        writeFile,
        onSearchProgress: () => () => {},
      },
    });
  });

  function renderWithReplace(onFilesChanged = vi.fn()) {
    render(
      <SearchPanel
        target="worktree"
        repos={[repo]}
        pending={false}
        error={null}
        onOpenMatch={vi.fn()}
        onFilesChanged={onFilesChanged}
        strings={strings}
      />,
    );
    return onFilesChanged;
  }

  /** Search, then open the replace box and type a replacement. */
  async function typeReplacement(value: string) {
    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    await screen.findByText("src/app.ts");
    fireEvent.click(screen.getByLabelText(strings.replaceToggle));
    fireEvent.change(screen.getByLabelText(strings.replaceWith), { target: { value } });
  }

  function plan() {
    fireEvent.click(document.querySelector("[data-replace-all]") as HTMLElement);
    return waitFor(() => expect(document.querySelector("[data-replace-preview]")).toBeTruthy());
  }

  it("plans the run and writes nothing until the reader confirms", async () => {
    disk.set("src/app.ts", "export const value = 1;\n");
    renderWithReplace();

    await typeReplacement("amount");
    await plan();

    // The prompt states the count, and the preview shows the line both ways.
    expect(screen.getByText("Replace 1 occurrences?")).toBeTruthy();
    expect(screen.getByText("export const value = 1;")).toBeTruthy();
    expect(screen.getByText("export const amount = 1;")).toBeTruthy();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("writes exactly the text it previewed, then refreshes the window", async () => {
    disk.set("src/app.ts", "export const value = 1;\n");
    const onFilesChanged = renderWithReplace();

    await typeReplacement("amount");
    await plan();
    fireEvent.click(document.querySelector("[data-replace-confirm]") as HTMLElement);

    await waitFor(() =>
      expect(writeFile).toHaveBeenCalledWith("worktree", "src/app.ts", "export const amount = 1;\n", {
        repoId: "root",
      }),
    );
    expect(onFilesChanged).toHaveBeenCalled();
    expect(await screen.findByText("Replaced 1 occurrences in 1 files")).toBeTruthy();
  });

  it("skips a file whose text moved instead of replacing the wrong span", async () => {
    // The hit was found on `value` at column 14; the file now holds something
    // else there. Overwriting it would edit a line the reader never saw.
    disk.set("src/app.ts", "export const total = 1;\n");
    const onFilesChanged = renderWithReplace();

    await typeReplacement("amount");
    await plan();

    expect(screen.getByText(strings.replaceNothing)).toBeTruthy();
    expect(screen.getByText("1 files changed on disk and were skipped")).toBeTruthy();
    expect(document.querySelector("[data-replace-confirm]")).toBeNull();

    fireEvent.click(document.querySelector("[data-replace-preview] button") as HTMLElement);
    expect(onFilesChanged).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("says there is nothing to replace when the replacement matches the text", async () => {
    disk.set("src/app.ts", "export const value = 1;\n");
    renderWithReplace();

    await typeReplacement("value");
    await plan();

    expect(screen.getByText(strings.replaceNothing)).toBeTruthy();
  });

  it("cancels without writing", async () => {
    disk.set("src/app.ts", "export const value = 1;\n");
    renderWithReplace();

    await typeReplacement("amount");
    await plan();
    fireEvent.click(screen.getByText(strings.entryPromptCancel));

    await waitFor(() => expect(document.querySelector("[data-replace-preview]")).toBeNull());
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("keeps the button disabled until the pattern is usable", async () => {
    renderWithReplace();
    fireEvent.click(screen.getByLabelText(strings.replaceToggle));
    const button = document.querySelector("[data-replace-all]") as HTMLButtonElement;
    // No query yet, so there is nothing to replace.
    expect(button.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(strings.search), { target: { value: "value" } });
    await screen.findByText("src/app.ts");
    await waitFor(() =>
      expect((document.querySelector("[data-replace-all]") as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

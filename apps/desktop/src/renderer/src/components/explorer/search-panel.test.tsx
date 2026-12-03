import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplorerRepoEntry, ExplorerSearchResult } from "../../../../shared/explorer-api";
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
  truncated: false,
  limitHit: null,
};

const search = vi.fn();

beforeEach(() => {
  search.mockReset();
  search.mockResolvedValue({ ok: true, ...found });
  vi.stubGlobal("desktopAPI", { explorer: { search } });
});

function renderPanel(onOpenMatch = vi.fn()) {
  render(
    <SearchPanel
      target="worktree"
      repos={[repo]}
      pending={false}
      error={null}
      onOpenMatch={onOpenMatch}
      strings={strings}
    />,
  );
  return onOpenMatch;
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

    // File row plus its matching line, and the summary above them. The line is
    // split around the highlighted hit, so the assertion is on the marker and
    // the line number rather than on one contiguous string.
    expect(await screen.findByText("src/app.ts")).toBeTruthy();
    expect(screen.getByText("1 results · 1 files")).toBeTruthy();
    expect(screen.getByText("value").tagName).toBe("MARK");
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("opens the hit at its line and column", async () => {
    const onOpenMatch = renderPanel();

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
    search.mockResolvedValue({ ok: true, files: [], scanned: 5, truncated: false, limitHit: null });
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
});

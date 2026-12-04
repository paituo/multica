import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplorerChangeSet, ExplorerFileEntry } from "../../../../shared/explorer-api";
import { ChangeList } from "./change-list";
import { EXPLORER_STRINGS } from "./strings";

/**
 * The stage/unstage/commit surface.
 *
 * What is worth pinning here is not the layout but the three rules the write
 * path relies on:
 *
 * - a commit never stages anything by itself (that is what makes the change
 *   list trustworthy),
 * - an unticked row is not touched, and a ticked row is a *request*, not a
 *   write — the button is the write,
 * - a conflicted file gets no tick at all, because "staged" does not mean what
 *   the tick would say.
 */

const strings = EXPLORER_STRINGS.en;

const gitStatus = vi.fn();
const stage = vi.fn();
const unstage = vi.fn();
const commit = vi.fn();

/** `MM` — staged and edited again, so it appears in both groups. */
function entry(path: string, indexStatus: string, worktreeStatus: string): ExplorerFileEntry {
  return {
    path,
    status: indexStatus + worktreeStatus,
    indexStatus,
    worktreeStatus,
    untracked: indexStatus === "?",
    additions: 1,
    deletions: 0,
  };
}

function changes(entries: ExplorerFileEntry[]): ExplorerChangeSet {
  return { entries, base: "HEAD" } as ExplorerChangeSet;
}

beforeEach(() => {
  gitStatus.mockReset();
  stage.mockReset();
  unstage.mockReset();
  commit.mockReset();
  stage.mockResolvedValue({ ok: true, paths: [] });
  unstage.mockResolvedValue({ ok: true, paths: [] });
  commit.mockResolvedValue({ ok: true, hash: "abc1234", summary: "abc1234 feat: x" });
  vi.stubGlobal("desktopAPI", { explorer: { gitStatus, stage, unstage, commit } });
});

async function renderList(entries: ExplorerFileEntry[], onFilesChanged = vi.fn()) {
  gitStatus.mockResolvedValue({ ok: true, ...changes(entries) });
  render(
    <ChangeList
      target="worktree"
      repoId="root"
      refreshToken={0}
      onOpenDiff={vi.fn()}
      onFilesChanged={onFilesChanged}
      strings={strings}
    />,
  );
  await waitFor(() => expect(document.querySelector("[data-commit-box]")).not.toBeNull());
  return onFilesChanged;
}

function checkbox(path: string) {
  return document.querySelector(`[data-change-check="${path}"]`) as HTMLInputElement | null;
}

describe("ChangeList staging", () => {
  it("ticks only the groups that can be staged, and never a conflict", async () => {
    await renderList([
      entry("src/a.ts", " ", "M"),
      entry("src/b.ts", "M", " "),
      entry("src/c.ts", "U", "U"),
    ]);

    // Unstaged and staged rows can be ticked; the conflicted one cannot.
    expect(checkbox("src/a.ts")).not.toBeNull();
    expect(checkbox("src/b.ts")).not.toBeNull();
    expect(checkbox("src/c.ts")).toBeNull();
  });

  it("stages exactly the ticked paths, and only when the button is pressed", async () => {
    const onFilesChanged = await renderList([entry("src/a.ts", " ", "M"), entry("src/b.ts", " ", "M")]);

    fireEvent.click(checkbox("src/a.ts") as HTMLInputElement);
    // A tick is a request, not a write.
    expect(stage).not.toHaveBeenCalled();

    const button = document.querySelector("[data-stage-selected]") as HTMLElement;
    expect(button.textContent).toBe("Stage 1 selected");
    fireEvent.click(button);

    await waitFor(() => expect(stage).toHaveBeenCalledWith("worktree", ["src/a.ts"], { repoId: "root" }));
    expect(unstage).not.toHaveBeenCalled();
    expect(onFilesChanged).toHaveBeenCalled();
  });

  it("unstages from the staged group with the same tick", async () => {
    await renderList([entry("src/b.ts", "M", " ")]);

    fireEvent.click(checkbox("src/b.ts") as HTMLInputElement);
    fireEvent.click(document.querySelector("[data-unstage-selected]") as HTMLElement);

    await waitFor(() => expect(unstage).toHaveBeenCalledWith("worktree", ["src/b.ts"], { repoId: "root" }));
    expect(stage).not.toHaveBeenCalled();
  });

  it("stages a whole group from its header", async () => {
    await renderList([entry("src/a.ts", " ", "M"), entry("src/b.ts", " ", "M")]);

    fireEvent.click(document.querySelector('[data-change-bulk="unstaged"]') as HTMLElement);

    await waitFor(() =>
      expect(stage).toHaveBeenCalledWith("worktree", ["src/a.ts", "src/b.ts"], { repoId: "root" }),
    );
  });

  it("reports a failed stage instead of pretending it worked", async () => {
    stage.mockResolvedValue({ ok: false, reason: "no-git" });
    const onFilesChanged = await renderList([entry("src/a.ts", " ", "M")]);

    fireEvent.click(checkbox("src/a.ts") as HTMLInputElement);
    fireEvent.click(document.querySelector("[data-stage-selected]") as HTMLElement);

    expect(await screen.findByText(strings.stageFailed)).toBeTruthy();
    expect(onFilesChanged).not.toHaveBeenCalled();
  });
});

describe("ChangeList commit", () => {
  it("refuses an empty message without touching git", async () => {
    await renderList([entry("src/b.ts", "M", " ")]);

    fireEvent.click(document.querySelector("[data-commit-button]") as HTMLElement);

    expect(commit).not.toHaveBeenCalled();
    expect(screen.getByText(strings.commitEmptyMessage)).toBeTruthy();
  });

  it("commits what is staged — and stages nothing else first", async () => {
    const onFilesChanged = await renderList([entry("src/b.ts", "M", " "), entry("src/a.ts", " ", "M")]);

    fireEvent.change(document.querySelector("[data-commit-message]") as HTMLElement, {
      target: { value: "feat: x" },
    });
    fireEvent.click(document.querySelector("[data-commit-button]") as HTMLElement);

    await waitFor(() => expect(commit).toHaveBeenCalledWith("worktree", "feat: x", { repoId: "root" }));
    // The whole point: the working tree is not swept into the commit.
    expect(stage).not.toHaveBeenCalled();
    expect(onFilesChanged).toHaveBeenCalled();
    expect(screen.getByText("Committed abc1234 feat: x")).toBeTruthy();
    // The box is cleared so the next commit starts empty.
    expect((document.querySelector("[data-commit-message]") as HTMLTextAreaElement).value).toBe("");
  });

  it("takes Ctrl+Enter as the commit chord", async () => {
    await renderList([entry("src/b.ts", "M", " ")]);

    const box = document.querySelector("[data-commit-message]") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "fix: y" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(commit).toHaveBeenCalledWith("worktree", "fix: y", { repoId: "root" }));
  });

  it("does not commit on a plain Enter — a message has a body", async () => {
    await renderList([entry("src/b.ts", "M", " ")]);

    const box = document.querySelector("[data-commit-message]") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "fix: y" } });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(commit).not.toHaveBeenCalled();
  });

  it("says the index emptied rather than showing a generic failure", async () => {
    commit.mockResolvedValue({ ok: false, reason: "nothing-staged" });
    await renderList([entry("src/b.ts", "M", " ")]);

    fireEvent.change(document.querySelector("[data-commit-message]") as HTMLElement, {
      target: { value: "feat: x" },
    });
    fireEvent.click(document.querySelector("[data-commit-button]") as HTMLElement);

    expect(await screen.findByText(strings.nothingStaged)).toBeTruthy();
  });

  it("reports the staged count so the reader knows what the commit will contain", async () => {
    await renderList([entry("src/b.ts", "M", " "), entry("src/c.ts", "M", " "), entry("src/a.ts", " ", "M")]);
    expect(screen.getByText("2 staged")).toBeTruthy();
  });
});

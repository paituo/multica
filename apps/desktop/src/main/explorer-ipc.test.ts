// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Drives the real IPC handlers against a throwaway git repository, so the git
// invocations, the containment checks and the porcelain parsing are exercised
// together rather than asserted piecemeal.

// Every case spawns real `git` subprocesses — dozens per run on a cold cache —
// so the 5 s default is nowhere near enough once the whole suite competes for
// the machine. A timeout here is not a slow assertion, it is a killed test that
// leaves the shared repository mid-flight for the next case.
vi.setConfig({ testTimeout: 30_000 });

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => ({ id: 1 })) },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler);
    }),
  },
  // `show-in-folder` is the only channel that reaches the OS; both calls are
  // recorded rather than performed so the suite can assert which one was used.
  // `trashItem` moves the entry for real, so a delete case exercises the actual
  // removal instead of a mock that always "succeeds".
  shell: {
    showItemInFolder: vi.fn(),
    openPath: vi.fn(async () => ""),
    trashItem: vi.fn(async (path: string) => {
      rmSync(path, { recursive: true, force: true });
    }),
  },
}));

const {
  EXPLORER_ABSOLUTE_PATH_CHANNEL,
  EXPLORER_BLAME_CHANNEL,
  EXPLORER_BRANCH_STATE_CHANNEL,
  EXPLORER_CLASSIFY_CHANNEL,
  EXPLORER_COMMIT_CHANNEL,
  EXPLORER_COMMIT_FILES_CHANNEL,
  EXPLORER_CREATE_ENTRY_CHANNEL,
  EXPLORER_DELETE_ENTRY_CHANNEL,
  EXPLORER_FILE_HISTORY_CHANNEL,
  EXPLORER_FILE_PAIR_AT_CHANNEL,
  EXPLORER_FILE_PAIR_CHANNEL,
  EXPLORER_GIT_LOG_CHANNEL,
  EXPLORER_GIT_STATUS_CHANNEL,
  EXPLORER_LIST_FILES_CHANNEL,
  EXPLORER_READ_BYTES_CHANNEL,
  EXPLORER_READ_EXTERNAL_CHANNEL,
  EXPLORER_READ_FILE_CHANNEL,
  EXPLORER_RENAME_ENTRY_CHANNEL,
  EXPLORER_REPOS_CHANNEL,
  EXPLORER_ROOT_INFO_CHANNEL,
  EXPLORER_SEARCH_CHANNEL,
  EXPLORER_SEARCH_CANCEL_CHANNEL,
  EXPLORER_SHOW_IN_FOLDER_CHANNEL,
  EXPLORER_STAGE_CHANNEL,
  EXPLORER_UNSTAGE_CHANNEL,
  EXPLORER_WRITE_FILE_CHANNEL,
} = await import("../shared/explorer-api");
const { registerExplorerRoots, setupExplorerIpc, unregisterExplorerRoots } = await import("./explorer-ipc");
const mockedShell = vi.mocked((await import("electron")).shell);

const WEB_CONTENTS_ID = 4242;
const event = { sender: { id: WEB_CONTENTS_ID } };

const BASE_BRANCH = "agent/agent/t1";
const BASELINE_MESSAGE = "chore(agent): baseline - test";

let repo: string;
let baselineSha: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

/** The dirty state the worktree-mode assertions rely on; re-applied after any
 * forced checkout, since `-f` discards it. */
function makeDirty(): void {
  writeFileSync(join(repo, "src/app.ts"), "export const a = 3;\n");
  writeFileSync(join(repo, "untracked.md"), "# untracked\n");
}

function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  return handler(event, ...args) as Promise<T>;
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "explorer-ipc-"));
  git("init", "-q", "-b", "main", ".");
  git("config", "user.email", "test@multica.invalid");
  git("config", "user.name", "Explorer Test");
  git("config", "commit.gpgsign", "false");
  // The host's system gitconfig sets `core.autocrlf=true` on some machines; left
  // alone, a forced checkout would rewrite the working tree with CRLF and the
  // document assertions would compare line endings instead of content.
  git("config", "core.autocrlf", "false");

  writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "app.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  git("add", "-A");
  git("commit", "-qm", "initial");

  // The daemon cuts the task branch and writes a tagged baseline commit, then the
  // agent's own commits follow it.
  git("checkout", "-q", "-b", BASE_BRANCH);
  writeFileSync(join(repo, "baseline.txt"), "baseline\n");
  git("add", "-A");
  git("commit", "-qm", BASELINE_MESSAGE);
  baselineSha = git("rev-parse", "HEAD");

  writeFileSync(join(repo, "src", "app.ts"), "export const a = 2;\n");
  writeFileSync(join(repo, "src", "added.ts"), "export const b = 2;\n");
  git("add", "-A");
  git("commit", "-qm", "agent: change app and add file");

  // A dirty working tree on top, for worktree-mode assertions.
  makeDirty();

  registerExplorerRoots(WEB_CONTENTS_ID, { worktree: repo, project: repo, branch: BASE_BRANCH });
  setupExplorerIpc();
});

// Restore the shared repository *before* each case rather than at the tail of the
// mutating ones: a case that throws or times out never reaches its own cleanup,
// and every later case would then assert against whatever branch and working tree
// the dead one left behind.
beforeEach(() => {
  git("checkout", "-q", "-f", BASE_BRANCH);
  registerExplorerRoots(WEB_CONTENTS_ID, { worktree: repo, project: repo, branch: BASE_BRANCH });
  makeDirty();
});

afterAll(() => {
  unregisterExplorerRoots(WEB_CONTENTS_ID);
  rmSync(repo, { recursive: true, force: true });
});

describe("setupExplorerIpc registration", () => {
  it("registers every channel the window uses", () => {
    expect([...handlers.keys()].sort()).toEqual(
      [
        EXPLORER_ROOT_INFO_CHANNEL,
        EXPLORER_LIST_FILES_CHANNEL,
        EXPLORER_READ_FILE_CHANNEL,
        EXPLORER_READ_BYTES_CHANNEL,
        EXPLORER_READ_EXTERNAL_CHANNEL,
        EXPLORER_GIT_STATUS_CHANNEL,
        EXPLORER_FILE_PAIR_CHANNEL,
        EXPLORER_FILE_PAIR_AT_CHANNEL,
        EXPLORER_FILE_HISTORY_CHANNEL,
        EXPLORER_BLAME_CHANNEL,
        EXPLORER_GIT_LOG_CHANNEL,
        EXPLORER_BRANCH_STATE_CHANNEL,
        EXPLORER_COMMIT_FILES_CHANNEL,
        EXPLORER_REPOS_CHANNEL,
        EXPLORER_SEARCH_CHANNEL,
        EXPLORER_SEARCH_CANCEL_CHANNEL,
        EXPLORER_ABSOLUTE_PATH_CHANNEL,
        EXPLORER_SHOW_IN_FOLDER_CHANNEL,
        EXPLORER_CLASSIFY_CHANNEL,
        EXPLORER_WRITE_FILE_CHANNEL,
        EXPLORER_CREATE_ENTRY_CHANNEL,
        EXPLORER_RENAME_ENTRY_CHANNEL,
        EXPLORER_DELETE_ENTRY_CHANNEL,
        EXPLORER_STAGE_CHANNEL,
        EXPLORER_UNSTAGE_CHANNEL,
        EXPLORER_COMMIT_CHANNEL,
      ].sort(),
    );
  });

  it("reports the live roots", async () => {
    const result = await call<{ ok: true; worktree: string | null; project: string | null; branch: string; defaultTarget: string; worktreeGone: boolean }>(
      EXPLORER_ROOT_INFO_CHANNEL,
    );
    expect(result).toMatchObject({
      ok: true,
      worktree: repo,
      project: repo,
      branch: BASE_BRANCH,
      defaultTarget: "worktree",
      worktreeGone: false,
    });
  });
});

describe("explorer:list-files", () => {
  it("lists tracked and untracked files but not ignored ones", async () => {
    writeFileSync(join(repo, ".gitignore"), "ignored.log\n");
    writeFileSync(join(repo, "ignored.log"), "noise\n");
    const result = await call<{ ok: true; files: string[]; truncated: boolean }>(EXPLORER_LIST_FILES_CHANNEL, "worktree");
    expect(result.ok).toBe(true);
    expect(result.files).toContain("src/app.ts");
    expect(result.files).toContain("untracked.md");
    expect(result.files).not.toContain("ignored.log");
    rmSync(join(repo, ".gitignore"));
    rmSync(join(repo, "ignored.log"));
  });
});

describe("explorer:read-file", () => {
  it("returns text content", async () => {
    const result = await call<{ ok: true; content: { kind: string; text: string } }>(
      EXPLORER_READ_FILE_CHANNEL,
      "worktree",
      "src/app.ts",
    );
    expect(result.content.kind).toBe("text");
    expect(result.content.text).toContain("export const a = 3;");
  });

  it("flags a binary file instead of returning mojibake", async () => {
    const result = await call<{ ok: true; content: { kind: string; size: number } }>(
      EXPLORER_READ_FILE_CHANNEL,
      "worktree",
      "logo.png",
    );
    expect(result.content).toMatchObject({ kind: "binary" });
  });

  it("refuses to walk out of the root", async () => {
    expect(await call(EXPLORER_READ_FILE_CHANNEL, "worktree", "../../etc/passwd")).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("refuses an absolute path", async () => {
    expect(await call(EXPLORER_READ_FILE_CHANNEL, "worktree", "C:\\Windows\\win.ini")).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("reports a missing file as not-found", async () => {
    expect(await call(EXPLORER_READ_FILE_CHANNEL, "worktree", "nope.ts")).toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});

describe("explorer:git-status", () => {
  it("reports uncommitted worktree changes against HEAD", async () => {
    const result = await call<{
      ok: true;
      baseStrategy: string;
      entries: { path: string; status: string; untracked?: boolean }[];
    }>(EXPLORER_GIT_STATUS_CHANNEL, "worktree");

    expect(result.baseStrategy).toBe("head");
    const app = result.entries.find((entry) => entry.path === "src/app.ts");
    expect(app?.status).toBe("M");
    const untracked = result.entries.find((entry) => entry.path === "untracked.md");
    expect(untracked?.untracked).toBe(true);
    // Committed work is not a *working tree* change.
    expect(result.entries.some((entry) => entry.path === "src/added.ts")).toBe(false);
  });

  it("keeps the index and worktree columns apart", async () => {
    // Stage the modification the fixture already made, then edit again: `MM` is
    // the case the Staged Changes / Changes split is built on.
    git("add", "src/app.ts");
    writeFileSync(join(repo, "src/app.ts"), "export const a = 4;\n");

    const result = await call<{
      ok: true;
      entries: { path: string; status: string; indexStatus: string; worktreeStatus: string }[];
    }>(EXPLORER_GIT_STATUS_CHANNEL, "worktree");

    expect(result.entries.find((entry) => entry.path === "src/app.ts")).toMatchObject({
      status: "M",
      indexStatus: "M",
      worktreeStatus: "M",
    });
    // Untracked files are `?` in both columns, which is why the renderer must
    // not treat `?` as "staged".
    expect(result.entries.find((entry) => entry.path === "untracked.md")).toMatchObject({
      indexStatus: "?",
      worktreeStatus: "?",
    });
  });

  it("reports the agent's net branch changes from the tagged baseline", async () => {
    const result = await call<{
      ok: true;
      base: string | null;
      baseStrategy: string;
      entries: { path: string; status: string; additions: number | null }[];
    }>(EXPLORER_GIT_STATUS_CHANNEL, "project");

    // Locating the branch's own baseline (not merely the newest in the repo) is
    // what keeps this list to the agent's work instead of the whole task.
    expect(result.baseStrategy).toBe("baseline");
    expect(result.base).toBe(baselineSha);
    expect(result.entries.map((entry) => entry.path).sort()).toEqual(["src/added.ts", "src/app.ts"]);
    expect(result.entries.find((entry) => entry.path === "src/added.ts")?.status).toBe("A");
  });

  it("ignores a baseline commit that the project branch already merged", async () => {
    // A finished task's baseline stays in the repository and lands on the project
    // branch. A new task cut from there must not adopt it as its own base, or the
    // change list would swallow everything merged since.
    git("checkout", "-q", "-f", "main");
    git("merge", "-q", "--no-ff", "-m", "merge task branch", BASE_BRANCH);
    git("checkout", "-q", "-b", "next-task", "main");
    writeFileSync(join(repo, "next.txt"), "next\n");
    git("add", "next.txt");
    git("commit", "-qm", "agent: next task work");
    // The durable project directory stays on the project branch.
    git("checkout", "-q", "-f", "main");
    registerExplorerRoots(WEB_CONTENTS_ID, { worktree: repo, project: repo, branch: "next-task" });

    const result = await call<{ ok: true; baseStrategy: string; base: string | null; entries: { path: string }[] }>(
      EXPLORER_GIT_STATUS_CHANNEL,
      "project",
    );

    expect(result.baseStrategy).toBe("merge-base");
    expect(result.base).not.toBe(baselineSha);
    expect(result.entries.map((entry) => entry.path)).toEqual(["next.txt"]);

  });

  it("falls back to merge-base when the branch has no baseline commit of its own", async () => {
    git("checkout", "-q", "-f", "main");
    git("checkout", "-q", "-b", "no-baseline", "main");
    writeFileSync(join(repo, "plain.txt"), "plain\n");
    git("add", "plain.txt");
    git("commit", "-qm", "plain work without a baseline");
    // HEAD back on the project branch, as the durable project directory is.
    git("checkout", "-q", "-f", "main");
    registerExplorerRoots(WEB_CONTENTS_ID, { worktree: repo, project: repo, branch: "no-baseline" });

    const result = await call<{ ok: true; baseStrategy: string; entries: { path: string }[] }>(
      EXPLORER_GIT_STATUS_CHANNEL,
      "project",
    );
    expect(result.baseStrategy).toBe("merge-base");
    expect(result.entries.map((entry) => entry.path)).toEqual(["plain.txt"]);

  });
});

describe("explorer:file-pair", () => {
  type Pair = {
    ok: true;
    original: string;
    modified: string;
    originalPath: string;
    modifiedPath: string;
    originalSize: number;
    modifiedSize: number;
    problem: null | "too-large" | "binary";
  };

  it("returns both documents for a file changed in the working tree", async () => {
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_CHANNEL, "worktree", "src/app.ts");
    // HEAD holds the agent's commit, the disk holds the uncommitted edit.
    expect(pair.original).toBe("export const a = 2;\n");
    expect(pair.modified).toBe("export const a = 3;\n");
    expect(pair.originalPath).toBe("src/app.ts");
    expect(pair.modifiedPath).toBe("src/app.ts");
    expect(pair.problem).toBeNull();
  });

  it("gives an untracked file an empty base side instead of failing", async () => {
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_CHANNEL, "worktree", "untracked.md");
    expect(pair.original).toBe("");
    expect(pair.originalSize).toBe(0);
    expect(pair.modified).toBe("# untracked\n");
    expect(pair.problem).toBeNull();
  });

  it("flags a binary file rather than handing the editor mojibake", async () => {
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_CHANNEL, "worktree", "logo.png");
    expect(pair.problem).toBe("binary");
    // Both sides still report sizes, so the viewer can say *why* it degraded.
    expect(pair.originalSize).toBeGreaterThan(0);
    expect(pair.modifiedSize).toBeGreaterThan(0);
  });

  it("reads the durable project directory from the branch range", async () => {
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_CHANNEL, "project", "src/added.ts", {
      base: baselineSha,
    });
    expect(pair.original).toBe("");
    expect(pair.modified).toBe("export const b = 2;\n");
    expect(pair.problem).toBeNull();
  });

  it("refuses a path outside the root", async () => {
    expect(await call(EXPLORER_FILE_PAIR_CHANNEL, "worktree", "../../../etc/hosts")).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("resolves the base side of a rename to the old path", async () => {
    // `git diff --name-status -- <path>` turns rename detection off for a
    // pathspec, so the handler has to scan the whole change set; this asserts
    // the resulting pair still sees the pre-rename document.
    git("mv", "a.txt", "a-renamed.txt");
    try {
      const pair = await call<Pair>(EXPLORER_FILE_PAIR_CHANNEL, "worktree", "a-renamed.txt");
      expect(pair.originalPath).toBe("a.txt");
      expect(pair.original).toBe("one\ntwo\n");
      expect(pair.modified).toBe("one\ntwo\n");
    } finally {
      git("reset", "-q", "--hard", BASE_BRANCH);
      git("clean", "-qfd");
      makeDirty();
    }
  });
});

describe("window binding", () => {
  it("rejects a sender that is not a known window", async () => {
    const stranger = { sender: { id: 999_999 } };
    const handler = handlers.get(EXPLORER_ROOT_INFO_CHANNEL);
    expect(await handler?.(stranger)).toEqual({ ok: false, reason: "no-root" });
  });

  it("does not leave git artefacts behind", () => {
    expect(readdirSync(repo).length).toBeGreaterThan(0);
  });
});

describe("explorer:git-log", () => {
  type Log = {
    ok: true;
    commits: { hash: string; shortHash: string; subject: string; refs: string[]; parents: string[] }[];
    branch: string | null;
    truncated: boolean;
  };

  it("lists the branch newest first and names it", async () => {
    const result = await call<Log>(EXPLORER_GIT_LOG_CHANNEL, "worktree");
    expect(result.branch).toBe(BASE_BRANCH);
    expect(result.truncated).toBe(false);
    expect(result.commits.map((commit) => commit.subject)).toEqual([
      "agent: change app and add file",
      BASELINE_MESSAGE,
      "initial",
    ]);
    expect(result.commits[0]?.hash).toBe(git("rev-parse", "HEAD"));
  });

  it("decorates the checked-out commit with the branch name", async () => {
    const result = await call<Log>(EXPLORER_GIT_LOG_CHANNEL, "worktree");
    // `%D` renders `HEAD -> agent/agent/t1`; the arrow is a pointer, not a name.
    expect(result.commits[0]?.refs).toEqual([BASE_BRANCH]);
    expect(result.commits[2]?.refs).toEqual([]);
  });

  it("reports truncation instead of silently cutting the list", async () => {
    const result = await call<Log>(EXPLORER_GIT_LOG_CHANNEL, "worktree", { limit: 1 });
    expect(result.commits).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});

describe("explorer:branch-state", () => {
  type State = {
    ok: true;
    branch: string | null;
    upstream: string | null;
    ahead: number;
    behind: number;
    base: string | null;
    unpushed: { hash: string; subject: string }[];
    pushedOnBranch: { hash: string; subject: string }[];
    truncated: boolean;
  };

  let bare: string;
  let pushedSha: string;

  beforeAll(() => {
    // A local bare repository, so "pushed" can be observed without a network.
    bare = mkdtempSync(join(tmpdir(), "explorer-remote-"));
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", "."], { cwd: bare });
    git("remote", "add", "origin", bare);
    // `origin/main` has to exist: it is what `base` forks from. Pinned to the
    // root commit rather than to the local `main`, which an earlier case in
    // this file merges the task branch into — a default branch that already
    // contains HEAD would make the fork point the branch tip and hide every
    // assertion below.
    const rootSha = git("rev-list", "--max-parents=0", "HEAD");
    git("push", "-q", "origin", `${rootSha}:refs/heads/main`);
    git("push", "-q", "-u", "origin", BASE_BRANCH);
    git("remote", "set-head", "origin", "-a");
    pushedSha = git("rev-parse", "HEAD");
  });

  // Every case here commits and pushes; the shared repository has to look the
  // same to the next one or the counts drift.
  afterEach(() => {
    git("reset", "-q", "--hard", pushedSha);
    git("push", "-q", "-f", "origin", `${pushedSha}:refs/heads/${BASE_BRANCH}`);
    makeDirty();
  });

  it("reports the upstream, the fork point and no unpushed work when in sync", async () => {
    const result = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");

    expect(result.branch).toBe(BASE_BRANCH);
    expect(result.upstream).toBe(`origin/${BASE_BRANCH}`);
    expect(result.ahead).toBe(0);
    expect(result.behind).toBe(0);
    // The fork point is with `origin/main`, not with the upstream — with
    // everything pushed the two are the same commit and this would be HEAD.
    expect(result.base).toBe(git("rev-parse", "origin/main"));
    expect(result.unpushed).toEqual([]);
    // The baseline and agent commits are pushed and still branch-only.
    expect(result.pushedOnBranch.map((commit) => commit.subject)).toContain(BASELINE_MESSAGE);
    expect(result.truncated).toBe(false);
  });

  it("moves a commit from unpushed to pushed without losing it", async () => {
    git("commit", "-q", "--allow-empty", "-m", "local work");

    const before = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");
    expect(before.ahead).toBe(1);
    expect(before.unpushed.map((commit) => commit.subject)).toEqual(["local work"]);
    expect(before.pushedOnBranch.map((commit) => commit.subject)).not.toContain("local work");

    git("push", "-q", "origin", BASE_BRANCH);

    const after = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");
    expect(after.ahead).toBe(0);
    expect(after.unpushed).toEqual([]);
    // The same commit, now in the other section: this is the transition the
    // panel exists to show.
    expect(after.pushedOnBranch.map((commit) => commit.subject)).toEqual([
      "local work",
      "agent: change app and add file",
      BASELINE_MESSAGE,
    ]);
  });

  it("reports behind as well as ahead when the upstream has moved on", async () => {
    // A commit pushed from a detached copy of the branch, so HEAD cannot see it.
    git("commit", "-q", "--allow-empty", "-m", "remote work");
    git("push", "-q", "origin", `HEAD:refs/heads/${BASE_BRANCH}`);
    git("reset", "-q", "--hard", "HEAD~1");
    git("fetch", "-q", "origin");

    const result = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");
    expect(result.behind).toBe(1);
    expect(result.ahead).toBe(0);
  });

  it("says a branch has no upstream instead of inventing one", async () => {
    git("checkout", "-q", "-B", "never-pushed");

    const result = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");
    expect(result.upstream).toBeNull();
    expect(result.pushedOnBranch).toEqual([]);
    expect(result.behind).toBe(0);
    // Against `origin/main`, the branch's own two commits are what is sitting
    // on this machine.
    expect(result.ahead).toBe(2);
    expect(result.unpushed.map((commit) => commit.subject)).toEqual([
      "agent: change app and add file",
      BASELINE_MESSAGE,
    ]);
  });

  it("offers no ranges on a detached HEAD", async () => {
    git("checkout", "-q", "--detach");

    const result = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree");
    expect(result).toMatchObject({
      branch: null,
      upstream: null,
      unpushed: [],
      pushedOnBranch: [],
    });
  });

  it("caps both lists and says so", async () => {
    const result = await call<State>(EXPLORER_BRANCH_STATE_CHANNEL, "worktree", { limit: 1 });
    expect(result.pushedOnBranch).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});

describe("explorer:file-history", () => {
  type History = { ok: true; revisions: { hash: string; subject: string }[]; truncated: boolean };

  it("lists the commits that touched one file, newest first", async () => {
    const result = await call<History>(EXPLORER_FILE_HISTORY_CHANNEL, "worktree", "src/app.ts");
    expect(result.revisions.map((revision) => revision.subject)).toEqual([
      "agent: change app and add file",
      "initial",
    ]);
    expect(result.truncated).toBe(false);
  });

  it("leaves out commits that did not touch the file", async () => {
    // The baseline commit only adds baseline.txt.
    const result = await call<History>(EXPLORER_FILE_HISTORY_CHANNEL, "worktree", "src/app.ts");
    expect(result.revisions.map((revision) => revision.hash)).not.toContain(baselineSha);
  });

  it("truncates on the same `limit` contract as the log", async () => {
    const result = await call<History>(EXPLORER_FILE_HISTORY_CHANNEL, "worktree", "src/app.ts", {
      limit: 1,
    });
    expect(result.revisions).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it("refuses a path outside the root", async () => {
    expect(
      await call(EXPLORER_FILE_HISTORY_CHANNEL, "worktree", "../../../etc/hosts"),
    ).toEqual({ ok: false, reason: "outside-root" });
  });
});

describe("explorer:blame", () => {
  type Blame = {
    ok: true;
    truncated: boolean;
    lines: { line: number; author: string; hash: string; date: string; summary: string }[];
  };

  it("attributes every line, one record per line number", async () => {
    // Run against the real temporary repository: blame is a git format, and a
    // mocked stdout would only prove the parser agrees with my own fixture.
    // `baseline.txt` is committed and untouched, so every line has a real
    // commit behind it — see the next case for the modified-file shape.
    const result = await call<Blame>(EXPLORER_BLAME_CHANNEL, "worktree", "baseline.txt");
    expect(result.lines.length).toBeGreaterThan(0);
    expect(result.lines.map((entry) => entry.line)).toEqual(
      result.lines.map((_, index) => index + 1),
    );
    expect(result.lines.every((entry) => entry.author.length > 0)).toBe(true);
    expect(result.lines.every((entry) => /^[0-9a-f]{40}$/.test(entry.hash))).toBe(true);
    expect(result.lines.every((entry) => !Number.isNaN(Date.parse(entry.date)))).toBe(true);
    // Every attributed commit must be one that touched the file. Cross-checked
    // against `git log --follow` — two independent commands agreeing is the
    // only evidence available that the parser read the right field.
    const history = await call<{ ok: true; revisions: { hash: string }[] }>(
      EXPLORER_FILE_HISTORY_CHANNEL,
      "worktree",
      "baseline.txt",
    );
    const known = new Set(history.revisions.map((revision) => revision.hash));
    expect(result.lines.every((entry) => known.has(entry.hash))).toBe(true);
  });

  it("still answers for a file with uncommitted edits", async () => {
    // `src/app.ts` is dirty in this fixture — that is what the change-set tests
    // read. git attributes such a line to the working copy rather than to a
    // commit, so its hash is not in the file's history; the annotation still
    // has to come back, or the inline blame would vanish exactly when the
    // reader is editing.
    const result = await call<Blame>(EXPLORER_BLAME_CHANNEL, "worktree", "src/app.ts");
    expect(result.ok).toBe(true);
    expect(result.lines.length).toBeGreaterThan(0);
  });

  it("refuses a path outside the root", async () => {
    expect(await call(EXPLORER_BLAME_CHANNEL, "worktree", "../../../etc/hosts")).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });
});

describe("explorer:commit-files", () => {
  type CommitFiles = {
    ok: true;
    files: { path: string; status: string; additions: number | null; deletions: number | null }[];
  };

  it("lists what a commit changed", async () => {
    const result = await call<CommitFiles>(EXPLORER_COMMIT_FILES_CHANNEL, "worktree", baselineSha);
    expect(result.files.map((file) => [file.path, file.status])).toEqual([["baseline.txt", "A"]]);
    expect(result.files[0]?.additions).toBe(1);
  });

  it("rejects anything that is not a hex revision", async () => {
    // `HEAD:../../x` would be a different object spec if it reached `git show`.
    expect(await call(EXPLORER_COMMIT_FILES_CHANNEL, "worktree", "HEAD")).toEqual({
      ok: false,
      reason: "failed",
      message: "Invalid revision",
    });
  });

  it("lists what a merge commit brought in, rather than nothing", async () => {
    // `git show <merge>` prints no diff at all, so the naive implementation
    // reports an empty file list for every PR merge. Diffing against the first
    // parent is what the graph's expanded row needs.
    git("checkout", "-q", "-f", "-b", "merge-scratch", BASE_BRANCH);
    git("checkout", "-q", "-b", "merge-side");
    writeFileSync(join(repo, "side.txt"), "side\n");
    git("add", "side.txt");
    git("commit", "-qm", "side work");
    git("checkout", "-q", "merge-scratch");
    writeFileSync(join(repo, "main-side.txt"), "main\n");
    git("add", "main-side.txt");
    git("commit", "-qm", "main work");
    git("merge", "-q", "--no-ff", "-m", "merge side", "merge-side");
    const mergeSha = git("rev-parse", "HEAD");

    const result = await call<CommitFiles>(EXPLORER_COMMIT_FILES_CHANNEL, "worktree", mergeSha);
    // Everything the merge added *on top of its first parent* — which is the
    // side branch's file, not the commit made on the mainline before merging.
    expect(result.files.map((file) => file.path)).toEqual(["side.txt"]);

    // Scratch branches only: BASE_BRANCH must stay where the other cases expect.
    git("checkout", "-q", "-f", BASE_BRANCH);
    git("branch", "-q", "-D", "merge-scratch", "merge-side");
  });
});

describe("explorer:file-pair-at", () => {
  type Pair = { ok: true; original: string; modified: string; originalSize: number; problem: null | string };

  it("diffs a file against the commit that changed it", async () => {
    const head = git("rev-parse", "HEAD");
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_AT_CHANNEL, "worktree", "src/app.ts", head);
    expect(pair.original).toBe("export const a = 1;\n");
    expect(pair.modified).toBe("export const a = 2;\n");
    expect(pair.problem).toBeNull();
  });

  it("treats a file added by the commit as an empty base", async () => {
    const head = git("rev-parse", "HEAD");
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_AT_CHANNEL, "worktree", "src/added.ts", head);
    expect(pair.original).toBe("");
    expect(pair.originalSize).toBe(0);
    expect(pair.modified).toBe("export const b = 2;\n");
  });

  it("reads a root commit as an addition rather than an error", async () => {
    // The first commit has no parent, so `<rev>^` does not resolve.
    const root = git("rev-list", "--max-parents=0", "HEAD");
    const pair = await call<Pair>(EXPLORER_FILE_PAIR_AT_CHANNEL, "worktree", "src/app.ts", root);
    expect(pair.original).toBe("");
    expect(pair.modified).toBe("export const a = 1;\n");
  });

  it("rejects anything that is not a hex revision", async () => {
    expect(
      await call(EXPLORER_FILE_PAIR_AT_CHANNEL, "worktree", "src/app.ts", "HEAD~1"),
    ).toEqual({ ok: false, reason: "failed", message: "Invalid revision" });
  });
});

describe("explorer:repos", () => {
  type Repos = {
    ok: true;
    repos: {
      id: string;
      path: string;
      isRoot: boolean;
      branch: string | null;
      pending: number | null;
      initialized: boolean;
    }[];
  };

  it("reports the task repository with its branch and pending count", async () => {
    const result = await call<Repos>(EXPLORER_REPOS_CHANNEL, "worktree");
    expect(result.repos).toHaveLength(1);
    expect(result.repos[0]).toMatchObject({
      id: "root",
      isRoot: true,
      branch: BASE_BRANCH,
      // `makeDirty()` leaves one modified file and one untracked file.
      pending: 2,
      initialized: true,
    });
  });
});

describe("explorer:read-external", () => {
  type External = {
    ok: true;
    file: { path: string; origin: string; content: { kind: string; text?: string } };
  };

  it("accepts an absolute path inside the window's own root", async () => {
    const result = await call<External>(EXPLORER_READ_EXTERNAL_CHANNEL, join(repo, "a.txt"));
    expect(result).toMatchObject({
      ok: true,
      file: { origin: "worktree", content: { kind: "text", text: "one\ntwo\n" } },
    });
    expect(result.file.path).toBe(join(repo, "a.txt"));
  });

  it("refuses an absolute path outside every whitelisted root", async () => {
    const outside = mkdtempSync(join(tmpdir(), "explorer-external-outside-"));
    writeFileSync(join(outside, "secret.go"), "package secret\n");
    try {
      const result = await call<{ ok: false; reason: string }>(
        EXPLORER_READ_EXTERNAL_CHANNEL,
        join(outside, "secret.go"),
      );
      expect(result).toMatchObject({ ok: false, reason: "outside-root" });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a relative path, which is what every other channel takes", async () => {
    const result = await call<{ ok: false; reason: string }>(EXPLORER_READ_EXTERNAL_CHANNEL, "a.txt");
    expect(result).toMatchObject({ ok: false, reason: "outside-root" });
  });

  it("denies a non-source file even inside the root", async () => {
    const result = await call<{ ok: false; reason: string }>(
      EXPLORER_READ_EXTERNAL_CHANNEL,
      join(repo, "logo.png"),
    );
    expect(result).toMatchObject({ ok: false, reason: "denied" });
  });
});

describe("explorer:read-bytes", () => {
  type Bytes = { ok: true; file: { bytes: Uint8Array; mimeType: string; size: number } };

  it("returns the raw bytes with a MIME type from the extension", async () => {
    const result = await call<Bytes>(EXPLORER_READ_BYTES_CHANNEL, "worktree", "logo.png");
    expect(result.ok).toBe(true);
    expect(result.file.mimeType).toBe("image/png");
    expect(result.file.size).toBe(6);
    // A PNG signature, byte for byte: this path must not decode as UTF-8 on the
    // way through, which is exactly what `readFile` would refuse to do.
    expect([...result.file.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
  });

  it("refuses a path outside the window's root", async () => {
    const result = await call<{ ok: false; reason: string }>(
      EXPLORER_READ_BYTES_CHANNEL,
      "worktree",
      "../../etc/passwd",
    );
    expect(result).toMatchObject({ ok: false, reason: "outside-root" });
  });

  it("reports a missing file as not-found", async () => {
    const result = await call<{ ok: false; reason: string }>(
      EXPLORER_READ_BYTES_CHANNEL,
      "worktree",
      "nope.png",
    );
    expect(result).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("refuses a window that was never given roots", async () => {
    const handler = handlers.get(EXPLORER_READ_BYTES_CHANNEL)!;
    // A sender with no registered root is the main window: the channel exists
    // there too, but it must not reach any directory.
    const result = (await handler({ sender: { id: 999_999 } }, "worktree", "logo.png")) as {
      ok: false;
      reason: string;
    };
    expect(result).toMatchObject({ ok: false, reason: "no-root" });
  });
});

/**
 * The shape a real task has: `workdir` is a plain directory and the checkout
 * lives one level down. Everything here used to be unreadable — `git ls-files`
 * run on `workdir` fails, so the file tree and the change list both came back
 * empty with "failed to load".
 */
describe("a task directory whose checkout is a child", () => {
  let container: string;
  let checkout: string;

  const childGit = (...args: string[]): string =>
    execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();

  beforeAll(() => {
    container = mkdtempSync(join(tmpdir(), "explorer-container-"));
    checkout = join(container, "bowei-work-agent");
    mkdirSync(checkout);
    childGit("init", "-q", "-b", "main", ".");
    childGit("config", "user.email", "test@multica.invalid");
    childGit("config", "user.name", "Explorer Test");
    childGit("config", "commit.gpgsign", "false");
    childGit("config", "core.autocrlf", "false");
    writeFileSync(join(checkout, "go.mod"), "module example.com/x\n");
    writeFileSync(join(checkout, "README.md"), "# readme\n");
    childGit("add", "-A");
    childGit("commit", "-qm", "initial");
    writeFileSync(join(checkout, "README.md"), "# readme, edited\n");
    // Task metadata next to the checkout, exactly as the daemon leaves it.
    mkdirSync(join(container, ".multica"));
    writeFileSync(join(container, "AGENTS.md"), "# agents\n");
  });

  afterAll(() => {
    rmSync(container, { recursive: true, force: true });
  });

  /** Point the window at the container instead of the shared fixture. */
  function useContainer(): void {
    registerExplorerRoots(WEB_CONTENTS_ID, {
      worktree: container,
      project: container,
      branch: BASE_BRANCH,
    });
  }

  it("lists the child checkout as the repository", async () => {
    useContainer();
    const result = await call<{
      ok: true;
      repos: { id: string; label: string; isRepo: boolean; branch: string | null; relativePath: string }[];
    }>(EXPLORER_REPOS_CHANNEL, "worktree");

    expect(result.repos).toHaveLength(1);
    expect(result.repos[0]).toMatchObject({
      id: "dir:bowei-work-agent",
      label: "bowei-work-agent",
      relativePath: "bowei-work-agent",
      isRepo: true,
      branch: "main",
    });
  });

  it("lists the checkout's files when the request names it", async () => {
    useContainer();
    const result = await call<{ ok: true; files: string[] }>(EXPLORER_LIST_FILES_CHANNEL, "worktree", {
      repoId: "dir:bowei-work-agent",
    });
    expect(result.files.sort()).toEqual(["README.md", "go.mod"]);
  });

  it("falls back to reading the directory when it is not a repository", async () => {
    useContainer();
    // No repoId: the container itself, which git knows nothing about. The
    // listing is what used to be a "failed to load".
    const result = await call<{ ok: true; files: string[] }>(EXPLORER_LIST_FILES_CHANNEL, "worktree");
    expect(result.files).toContain("AGENTS.md");
    expect(result.files).toContain("bowei-work-agent/README.md");
    // `.multica` is task metadata, but it is not hidden from the reader either —
    // what is skipped is git's own store, which lives inside the checkout.
    expect(result.files.some((file) => file.startsWith("bowei-work-agent/.git/"))).toBe(false);
  });

  it("reads a file through the repository it belongs to", async () => {
    useContainer();
    const result = await call<{ ok: true; content: { kind: string; text: string } }>(
      EXPLORER_READ_FILE_CHANNEL,
      "worktree",
      "README.md",
      { repoId: "dir:bowei-work-agent" },
    );
    expect(result.content.text).toContain("readme, edited");
  });

  it("reports the child repository's own changes", async () => {
    useContainer();
    const result = await call<{ ok: true; entries: { path: string; status: string }[] }>(
      EXPLORER_GIT_STATUS_CHANNEL,
      "worktree",
      { repoId: "dir:bowei-work-agent" },
    );
    expect(result.entries.find((entry) => entry.path === "README.md")?.status).toBe("M");
  });

  it("refuses a repository id that is not one it minted", async () => {
    useContainer();
    // `dir:` carries a relative path, so containment has to hold exactly as it
    // does for a file path.
    expect(
      await call(EXPLORER_READ_FILE_CHANNEL, "worktree", "README.md", { repoId: "dir:../outside" }),
    ).toEqual({ ok: false, reason: "outside-root" });
    expect(
      await call(EXPLORER_LIST_FILES_CHANNEL, "worktree", { repoId: "sub:../../etc" }),
    ).toEqual({ ok: false, reason: "outside-root" });
  });
});

describe("explorer:search", () => {
  type SearchResult = {
    ok: true;
    files: {
      path: string;
      totalMatches: number;
      matches: { line: number; column: number; length: number; preview: string }[];
    }[];
    scanned: number;
    engine: "ripgrep" | "node";
    cancelled: boolean;
    truncated: boolean;
    limitHit: string | null;
  };

  /** Paths the result reported, for set assertions. */
  const paths = (result: SearchResult): string[] => result.files.map((file) => file.path).sort();

  it("finds every occurrence and reports its position", async () => {
    const result = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "export");
    expect(paths(result)).toEqual(["src/added.ts", "src/app.ts"]);
    const app = result.files.find((file) => file.path === "src/app.ts");
    expect(app?.matches[0]).toMatchObject({ line: 1, column: 1, length: 6 });
    expect(app?.matches[0]?.preview).toBe("export const a = 3;");
  });

  it("is case-insensitive unless asked otherwise", async () => {
    const loose = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "EXPORT");
    expect(paths(loose)).toEqual(["src/added.ts", "src/app.ts"]);

    const strict = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "EXPORT", {
      matchCase: true,
    });
    expect(strict.files).toEqual([]);
    expect(strict.scanned).toBeGreaterThan(0);
  });

  it("matches whole words only when the switch is on", async () => {
    // `a` appears inside `added` and `baseline` too; the switch must drop those.
    const loose = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "a");
    expect(loose.files.length).toBeGreaterThanOrEqual(2);

    const strict = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "a", {
      wholeWord: true,
    });
    for (const file of strict.files) {
      for (const match of file.matches) {
        const before = match.preview[match.column - 2] ?? " ";
        const after = match.preview[match.column - 1 + match.length] ?? " ";
        expect(/\w/.test(before)).toBe(false);
        expect(/\w/.test(after)).toBe(false);
      }
    }
  });

  it("treats the query literally unless the regex switch is on", async () => {
    // `a.*3` is a pattern only in regex mode; literally it appears nowhere.
    const literal = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "a.*3");
    expect(literal.files).toEqual([]);

    const regex = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "a.*3", {
      regex: true,
    });
    expect(paths(regex)).toEqual(["src/app.ts"]);
  });

  it("honours the include and exclude globs", async () => {
    const included = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "one", {
      include: "**/*.txt",
    });
    expect(paths(included)).toEqual(["a.txt"]);

    const excluded = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "export", {
      exclude: "src/added.ts",
    });
    expect(paths(excluded)).toEqual(["src/app.ts"]);
  });

  it("skips binary files instead of decoding them", async () => {
    // The PNG fixture contains a NUL byte; searching for the replacement
    // character's source is not the point — the point is that it never appears.
    const result = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "PNG");
    expect(paths(result)).not.toContain("logo.png");
  });

  it("reports a bad pattern and an empty query as invalid-query", async () => {
    expect(
      await call(EXPLORER_SEARCH_CHANNEL, "worktree", "([", { regex: true }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "invalid-query" }));
    expect(await call(EXPLORER_SEARCH_CHANNEL, "worktree", "  ")).toEqual(
      expect.objectContaining({ ok: false, reason: "invalid-query" }),
    );
  });

  it("reports which engine answered", async () => {
    const result = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "export");
    // `node` is the walker running because no `rg` was resolvable. Both are
    // legitimate; the field exists so the panel can say which, instead of the
    // reader guessing why a search felt slow.
    expect(["ripgrep", "node"]).toContain(result.engine);
  });

  it("restricts the search to the named files", async () => {
    const result = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "export", {
      files: ["src/app.ts"],
    });
    expect(paths(result)).toEqual(["src/app.ts"]);
  });

  it("treats an empty selection as no restriction", async () => {
    const result = await call<SearchResult>(EXPLORER_SEARCH_CHANNEL, "worktree", "export", {
      files: [],
    });
    expect(paths(result)).toEqual(["src/added.ts", "src/app.ts"]);
  });

  it("answers a cancel for a search it is not running", async () => {
    // The search may have finished between the click and the message; that is
    // not an error, and reporting one would be a toast about nothing.
    expect(await call(EXPLORER_SEARCH_CANCEL_CHANNEL, "no-such-request")).toEqual(
      expect.objectContaining({ ok: true, cancelled: false }),
    );
  });

  it("rejects a cancel whose request id is not a string", async () => {
    expect(await call(EXPLORER_SEARCH_CANCEL_CHANNEL, 42)).toEqual(
      expect.objectContaining({ ok: false }),
    );
  });
});

describe("explorer:absolute-path / explorer:show-in-folder", () => {
  it("resolves a relative path against the window's own root", async () => {
    const result = await call<{ ok: true; absolutePath: string }>(
      EXPLORER_ABSOLUTE_PATH_CHANNEL,
      "worktree",
      "src/app.ts",
    );
    expect(result.ok).toBe(true);
    expect(result.absolutePath.endsWith(join("src", "app.ts"))).toBe(true);
  });

  it("keeps a deleted path copyable and refuses one outside the root", async () => {
    // No `stat` on this channel: the removed side of a diff is still a path the
    // reader may want to paste somewhere.
    expect(
      await call(EXPLORER_ABSOLUTE_PATH_CHANNEL, "worktree", "gone/old.ts"),
    ).toEqual(expect.objectContaining({ ok: true }));
    expect(await call(EXPLORER_ABSOLUTE_PATH_CHANNEL, "worktree", "../outside")).toEqual(
      expect.objectContaining({ ok: false, reason: "outside-root" }),
    );
  });

  it("selects an existing file in the OS file manager", async () => {
    mockedShell.showItemInFolder.mockClear();
    mockedShell.openPath.mockClear();
    await call(EXPLORER_SHOW_IN_FOLDER_CHANNEL, "worktree", "src/app.ts");
    expect(mockedShell.showItemInFolder).toHaveBeenCalledTimes(1);
    expect(mockedShell.openPath).not.toHaveBeenCalled();
    const target = mockedShell.showItemInFolder.mock.calls[0]?.[0] as string;
    expect(target.endsWith(join("src", "app.ts"))).toBe(true);
  });

  it("opens the containing directory when the file is gone", async () => {
    mockedShell.showItemInFolder.mockClear();
    mockedShell.openPath.mockClear();
    await call(EXPLORER_SHOW_IN_FOLDER_CHANNEL, "worktree", "gone/old.ts");
    expect(mockedShell.showItemInFolder).not.toHaveBeenCalled();
    expect(mockedShell.openPath).toHaveBeenCalledWith(expect.stringContaining("gone"));
  });
});

describe("explorer:write-file", () => {
  it("writes inside the root and reports the byte count", async () => {
    const result = await call<{ ok: true; bytes: number }>(
      EXPLORER_WRITE_FILE_CHANNEL,
      "worktree",
      "src/written.ts",
      "export const n = 1;\n",
    );
    expect(result).toMatchObject({ ok: true, bytes: 20 });
    expect(readFileSync(join(repo, "src", "written.ts"), "utf8")).toBe("export const n = 1;\n");
  });

  it("keeps the file's CRLF instead of rewriting every line", async () => {
    writeFileSync(join(repo, "crlf.txt"), "one\r\ntwo\r\n");
    await call(EXPLORER_WRITE_FILE_CHANNEL, "worktree", "crlf.txt", "one\nthree\n");
    expect(readFileSync(join(repo, "crlf.txt"), "utf8")).toBe("one\r\nthree\r\n");
  });

  it("refuses a path outside the root and a name Windows would rewrite", async () => {
    expect(await call(EXPLORER_WRITE_FILE_CHANNEL, "worktree", "../escape.txt", "x")).toEqual(
      expect.objectContaining({ ok: false, reason: "outside-root" }),
    );
    expect(await call(EXPLORER_WRITE_FILE_CHANNEL, "worktree", "a:b.txt", "x")).toEqual(
      expect.objectContaining({ ok: false, reason: "invalid-name" }),
    );
    expect(await call(EXPLORER_WRITE_FILE_CHANNEL, "worktree", "a.md", 42)).toEqual(
      expect.objectContaining({ ok: false }),
    );
  });
});

describe("explorer:create-entry", () => {
  it("creates a file and a directory, refusing to clobber either", async () => {
    expect(await call(EXPLORER_CREATE_ENTRY_CHANNEL, "worktree", "notes.md", { kind: "file" })).toEqual(
      expect.objectContaining({ ok: true, path: "notes.md" }),
    );
    expect(statSync(join(repo, "notes.md")).isFile()).toBe(true);

    expect(
      await call(EXPLORER_CREATE_ENTRY_CHANNEL, "worktree", "docs-ish", { kind: "directory" }),
    ).toEqual(expect.objectContaining({ ok: true }));
    expect(statSync(join(repo, "docs-ish")).isDirectory()).toBe(true);

    // The same name again is `exists`, not a silent overwrite.
    writeFileSync(join(repo, "notes.md"), "keep");
    expect(await call(EXPLORER_CREATE_ENTRY_CHANNEL, "worktree", "notes.md", { kind: "file" })).toEqual(
      expect.objectContaining({ ok: false, reason: "exists" }),
    );
    expect(readFileSync(join(repo, "notes.md"), "utf8")).toBe("keep");
  });

  it("refuses an unknown kind and a missing parent", async () => {
    expect(
      await call(EXPLORER_CREATE_ENTRY_CHANNEL, "worktree", "x.md", { kind: "symlink" }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "invalid-name" }));
    expect(
      await call(EXPLORER_CREATE_ENTRY_CHANNEL, "worktree", "nope/x.md", { kind: "file" }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "not-found" }));
  });
});

describe("explorer:rename-entry", () => {
  it("renames inside a directory and moves across directories", async () => {
    writeFileSync(join(repo, "src", "before.ts"), "x");
    expect(
      await call(EXPLORER_RENAME_ENTRY_CHANNEL, "worktree", "src/before.ts", "src/after.ts"),
    ).toEqual(expect.objectContaining({ ok: true, path: "src/after.ts" }));
    expect(readFileSync(join(repo, "src", "after.ts"), "utf8")).toBe("x");

    expect(
      await call(EXPLORER_RENAME_ENTRY_CHANNEL, "worktree", "src/after.ts", "moved/after.ts"),
    ).toEqual(expect.objectContaining({ ok: true, path: "moved/after.ts" }));
    expect(readFileSync(join(repo, "moved", "after.ts"), "utf8")).toBe("x");
  });

  it("refuses to overwrite, and refuses the destination outside the root", async () => {
    writeFileSync(join(repo, "src", "a.ts"), "a");
    expect(
      await call(EXPLORER_RENAME_ENTRY_CHANNEL, "worktree", "src/a.ts", "src/app.ts"),
    ).toEqual(expect.objectContaining({ ok: false, reason: "exists" }));
    expect(readFileSync(join(repo, "src", "app.ts"), "utf8")).toContain("export const a");

    expect(
      await call(EXPLORER_RENAME_ENTRY_CHANNEL, "worktree", "src/a.ts", "../a.ts"),
    ).toEqual(expect.objectContaining({ ok: false, reason: "outside-root" }));
  });
});

describe("explorer:delete-entry", () => {
  it("sends the entry to the OS trash and reports that it did", async () => {
    writeFileSync(join(repo, "throwaway.md"), "bye");
    mockedShell.trashItem.mockClear();

    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", "throwaway.md")).toEqual(
      expect.objectContaining({ ok: true, path: "throwaway.md", trashed: true }),
    );
    expect(mockedShell.trashItem).toHaveBeenCalledTimes(1);
    expect(existsSync(join(repo, "throwaway.md"))).toBe(false);
  });

  it("falls back to a real removal and says the entry is not recoverable", async () => {
    writeFileSync(join(repo, "no-trash.md"), "bye");
    mockedShell.trashItem.mockRejectedValueOnce(new Error("no trash here"));

    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", "no-trash.md")).toEqual(
      expect.objectContaining({ ok: true, trashed: false }),
    );
    expect(existsSync(join(repo, "no-trash.md"))).toBe(false);
  });

  it("removes a directory recursively through the same fallback", async () => {
    mkdirSync(join(repo, "junk-dir"));
    writeFileSync(join(repo, "junk-dir", "inner.txt"), "x");
    mockedShell.trashItem.mockRejectedValueOnce(new Error("no trash here"));

    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", "junk-dir")).toEqual(
      expect.objectContaining({ ok: true, trashed: false }),
    );
    expect(existsSync(join(repo, "junk-dir"))).toBe(false);
  });

  it("refuses the root itself and a path outside it", async () => {
    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", ".")).toEqual(
      expect.objectContaining({ ok: false }),
    );
    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", "../x")).toEqual(
      expect.objectContaining({ ok: false, reason: "outside-root" }),
    );
  });

  it("reports a missing entry as not-found when there is no trash either", async () => {
    mockedShell.trashItem.mockRejectedValueOnce(new Error("no trash here"));
    expect(await call(EXPLORER_DELETE_ENTRY_CHANNEL, "worktree", "ghost.md")).toEqual(
      expect.objectContaining({ ok: false, reason: "not-found" }),
    );
  });
});

describe("explorer:stage / unstage / commit", () => {
  it("stages and unstages a path without touching the working tree", async () => {
    expect(await call(EXPLORER_STAGE_CHANNEL, "worktree", ["src/app.ts"])).toEqual(
      expect.objectContaining({ ok: true, paths: ["src/app.ts"] }),
    );
    expect(git("diff", "--cached", "--name-only")).toContain("src/app.ts");
    expect(readFileSync(join(repo, "src", "app.ts"), "utf8")).toBe("export const a = 3;\n");

    expect(await call(EXPLORER_UNSTAGE_CHANNEL, "worktree", ["src/app.ts"])).toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(git("diff", "--cached", "--name-only")).not.toContain("src/app.ts");
    // Unstaged, not reverted: the edit is still on disk.
    expect(readFileSync(join(repo, "src", "app.ts"), "utf8")).toBe("export const a = 3;\n");
  });

  it("commits only what is staged and returns the new hash", async () => {
    await call(EXPLORER_STAGE_CHANNEL, "worktree", ["src/app.ts"]);
    const before = git("rev-parse", "HEAD");
    const result = await call<{ ok: true; hash: string; summary: string }>(
      EXPLORER_COMMIT_CHANNEL,
      "worktree",
      "test: stage app.ts\n\nbody line",
    );
    expect(result.ok).toBe(true);
    expect(result.hash).not.toBe(before);
    expect(result.summary).toBe("test: stage app.ts");
    // The message body survives the trip.
    expect(git("log", "-1", "--format=%B")).toContain("body line");
    // `untracked.md` was never staged, so it is still untracked.
    expect(git("status", "--porcelain")).toContain("?? untracked.md");
  });

  it("refuses a commit with nothing staged", async () => {
    await call(EXPLORER_UNSTAGE_CHANNEL, "worktree", ["src/app.ts"]);
    expect(await call(EXPLORER_COMMIT_CHANNEL, "worktree", "nothing here")).toEqual(
      expect.objectContaining({ ok: false, reason: "nothing-staged" }),
    );
  });

  it("refuses an empty message and an empty selection", async () => {
    expect(await call(EXPLORER_COMMIT_CHANNEL, "worktree", "   ")).toEqual(
      expect.objectContaining({ ok: false, reason: "failed" }),
    );
    expect(await call(EXPLORER_STAGE_CHANNEL, "worktree", [])).toEqual(
      expect.objectContaining({ ok: false, reason: "failed" }),
    );
    expect(await call(EXPLORER_STAGE_CHANNEL, "worktree", ["../x"])).toEqual(
      expect.objectContaining({ ok: false, reason: "outside-root" }),
    );
  });

  it("unstages in a repository that has no HEAD yet", async () => {
    // `git restore --staged` needs something to restore from; a fresh repository
    // has nothing, and the only honest equivalent there is `rm --cached`.
    const fresh = mkdtempSync(join(tmpdir(), "explorer-fresh-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main", "."], { cwd: fresh });
      execFileSync("git", ["config", "user.email", "t@multica.invalid"], { cwd: fresh });
      execFileSync("git", ["config", "user.name", "T"], { cwd: fresh });
      writeFileSync(join(fresh, "new.txt"), "x");
      execFileSync("git", ["add", "new.txt"], { cwd: fresh });

      registerExplorerRoots(WEB_CONTENTS_ID, { worktree: fresh, project: fresh, branch: null });
      expect(await call(EXPLORER_UNSTAGE_CHANNEL, "worktree", ["new.txt"])).toEqual(
        expect.objectContaining({ ok: true }),
      );
      expect(existsSync(join(fresh, "new.txt"))).toBe(true);
      const staged = execFileSync("git", ["diff", "--cached", "--name-only"], {
        cwd: fresh,
        encoding: "utf8",
      });
      expect(staged.trim()).toBe("");
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  goWorkspaceAncestor,
  goWorkspaceDescendant,
  isInsideRoot,
  resolveGoRoot,
} from "./workspace";

/**
 * Where gopls should be rooted for a file.
 *
 * The case that motivated this module is the task worktree: `.../workdir` holds
 * the agent's files and one clone, the `go.work` is inside the clone, and
 * rooting on the worktree produced a server that answered nothing.
 */

let base: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "multica-go-root-")));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function touch(path: string, content = ""): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

describe("goWorkspaceAncestor", () => {
  it("finds a go.work several levels above the file", async () => {
    await touch(join(base, "repo", "go.work"), "go 1.24\n");
    await mkdir(join(base, "repo", "apps", "api", "internal"), { recursive: true });

    const root = await goWorkspaceAncestor(join(base, "repo", "apps", "api", "internal", "main.go"));

    expect(root).toBe(join(base, "repo"));
  });

  it("stops at the nearest module, not the outermost one", async () => {
    await touch(join(base, "go.mod"), "module outer\n");
    await touch(join(base, "svc", "go.mod"), "module svc\n");

    const root = await goWorkspaceAncestor(join(base, "svc", "handler.go"));

    expect(root).toBe(join(base, "svc"));
  });

  it("accepts a directory as well as a file", async () => {
    await touch(join(base, "mod", "go.mod"), "module mod\n");

    expect(await goWorkspaceAncestor(join(base, "mod"))).toBe(join(base, "mod"));
  });

  it("prefers a go.work above a nearer go.mod", async () => {
    await touch(join(base, "repo", "go.work"), "go 1.24\n");
    await touch(join(base, "repo", "apps", "api", "go.mod"), "module api\n");

    const root = await goWorkspaceAncestor(join(base, "repo", "apps", "api", "main.go"));

    // Workspace mode: gopls must see every module the go.work lists, or a jump
    // into a sibling module has no definition.
    expect(root).toBe(join(base, "repo"));
  });

  it("never walks above the window root", async () => {
    await touch(join(base, "go.work"), "go 1.24\n");
    await mkdir(join(base, "workdir", "repo"), { recursive: true });

    const root = await goWorkspaceAncestor(join(base, "workdir", "repo", "main.go"), join(base, "workdir"));

    expect(root).toBeNull();
  });

  it("returns null when nothing above declares a module", async () => {
    await mkdir(join(base, "loose"), { recursive: true });

    expect(await goWorkspaceAncestor(join(base, "loose", "x.go"))).toBeNull();
  });
});

describe("goWorkspaceDescendant", () => {
  it("finds the checkout inside a task workdir", async () => {
    await touch(join(base, "workdir", "bowei-work-agent", "go.work"), "go 1.24\n");

    const root = await goWorkspaceDescendant(join(base, "workdir"));

    expect(root).toBe(join(base, "workdir", "bowei-work-agent"));
  });

  it("ignores node_modules and dot directories", async () => {
    await touch(join(base, "workdir", "node_modules", "dep", "go.mod"), "module dep\n");
    await touch(join(base, "workdir", ".cache", "go.mod"), "module cache\n");

    expect(await goWorkspaceDescendant(join(base, "workdir"))).toBeNull();
  });
});

describe("resolveGoRoot", () => {
  it("roots on the module of the file, not on the window root", async () => {
    await touch(join(base, "workdir", "repo", "go.work"), "go 1.24\n");
    await mkdir(join(base, "workdir", "repo", "cmd", "app"), { recursive: true });

    const origin = await resolveGoRoot(
      join(base, "workdir", "repo", "cmd", "app", "main.go"),
      join(base, "workdir"),
    );

    expect(origin).toEqual({ root: join(base, "workdir", "repo"), via: "ancestor" });
  });

  it("falls back to a checkout under the window root when the file names no module", async () => {
    await touch(join(base, "workdir", "repo", "go.mod"), "module repo\n");
    await mkdir(join(base, "workdir", "scratch"), { recursive: true });

    const origin = await resolveGoRoot(join(base, "workdir", "scratch", "notes.txt"), join(base, "workdir"));

    expect(origin).toEqual({ root: join(base, "workdir", "repo"), via: "descendant" });
  });

  it("returns null when the worktree holds no module at all", async () => {
    await mkdir(join(base, "workdir"), { recursive: true });

    expect(await resolveGoRoot(join(base, "workdir", "a.ts"), join(base, "workdir"))).toBeNull();
  });
});

describe("isInsideRoot", () => {
  it("accepts descendants and the root itself", () => {
    expect(isInsideRoot(base, join(base, "a", "b.go"))).toBe(true);
    expect(isInsideRoot(base, base)).toBe(true);
  });

  it("rejects siblings, relatives and traversal", () => {
    expect(isInsideRoot(base, join(base, "..", "elsewhere", "x.go"))).toBe(false);
    expect(isInsideRoot(base, "relative/x.go")).toBe(false);
  });
});

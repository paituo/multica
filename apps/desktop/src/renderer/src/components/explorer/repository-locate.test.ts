import { describe, expect, it } from "vitest";
import type { ExplorerRepoEntry } from "../../../../shared/explorer-api";
import { locateInRepos } from "./repository-locate";

/**
 * The translation a symbol jump needs.
 *
 * `classify` answers in window-root coordinates; a tab, the file tree and the
 * diff lookup all speak "repository + path inside it". Getting this wrong is not
 * cosmetic: a jumped-to file used to open as a *second* tab beside the one the
 * tree had already opened, was never selected in the tree, and lost
 * `autoReveal` for good.
 */
const repo = (id: string, relativePath: string): ExplorerRepoEntry => ({
  id,
  label: id,
  path: `C:/work/${relativePath}`,
  relativePath,
  isRoot: relativePath === "",
  isRepo: true,
  branch: "main",
  pending: 0,
  initialized: true,
});

/** The daemon layout: the target root is a plain folder, checkouts one level down. */
const container = [repo("dir:api", "repo/api"), repo("dir:web", "repo/web")];
const single = [repo("root", "")];

describe("locateInRepos", () => {
  it("maps a root-relative path onto the repository that owns it", () => {
    expect(locateInRepos(container, "repo/api/internal/x.go")).toEqual({
      repoId: "dir:api",
      path: "internal/x.go",
    });
    expect(locateInRepos(container, "repo/web/src/a.ts")).toEqual({
      repoId: "dir:web",
      path: "src/a.ts",
    });
  });

  it("leaves a single-repository root untouched", () => {
    expect(locateInRepos(single, "src/main.ts")).toEqual({ repoId: "root", path: "src/main.ts" });
  });

  it("prefers the longest matching prefix", () => {
    const nested = [repo("root", ""), repo("dir:api", "api"), repo("dir:deep", "api/deep")];
    expect(locateInRepos(nested, "api/deep/x.go")).toEqual({ repoId: "dir:deep", path: "x.go" });
    expect(locateInRepos(nested, "api/y.go")).toEqual({ repoId: "dir:api", path: "y.go" });
  });

  it("does not match a prefix that is only a partial segment", () => {
    // `repo/apifoo/...` is not inside `repo/api`.
    expect(locateInRepos(container, "repo/apifoo/x.go")).toBeNull();
  });

  it("returns null while the repository list is still unknown", () => {
    expect(locateInRepos(null, "repo/api/x.go")).toBeNull();
    expect(locateInRepos([], "x.go")).toBeNull();
  });
});

import type { ExplorerRepoEntry } from "../../../../shared/explorer-api";

/**
 * Which repository section owns a window-root-relative path.
 *
 * The main process answers a symbol jump with a path relative to the window
 * root — only it knows the absolute locations — while everything else in this
 * window speaks "repository id + path inside that repository": tab identity, the
 * file tree, `autoReveal`, the diff lookup. The two forms differ whenever the
 * target is a container (the daemon checks a repository out at
 * `workdir/<repo>` and leaves `workdir` a plain folder).
 *
 * The translation is a longest-prefix match over the repository list, on whole
 * path segments: `dir:api` owns `repo/api`, so `repo/api/internal/x.go` becomes
 * `dir:api` + `internal/x.go`, and `repo/apifoo/x.go` belongs to nobody.
 *
 * Returns null when the list is not known yet (the caller then falls back to
 * the root-relative form, which is correct for a single-repository window).
 */
export function locateInRepos(
  repos: ExplorerRepoEntry[] | null,
  relative: string,
): { repoId: string; path: string } | null {
  if (!repos || repos.length === 0) return null;
  let best: ExplorerRepoEntry | null = null;
  for (const repo of repos) {
    const prefix = repo.relativePath;
    // An empty prefix is the root repository and contains everything; a set one
    // has to match a whole segment, not a name that merely starts the same.
    if (prefix && relative !== prefix && !relative.startsWith(`${prefix}/`)) continue;
    if (!best || prefix.length > best.relativePath.length) best = repo;
  }
  if (!best) return null;
  const prefix = best.relativePath;
  const path = prefix ? relative.slice(prefix.length).replace(/^\//, "") : relative;
  return { repoId: best.id, path };
}

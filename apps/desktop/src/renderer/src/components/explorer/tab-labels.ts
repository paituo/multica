import type { ExplorerTab } from "@/stores/explorer-tabs";

/**
 * Tab labels, following VS Code's `workbench.editor.labelFormat: "default"`.
 *
 * The setting means: *"Shows the name of the file. When there are tabs with the
 * same name in the same group, a distinguishing part of the path is added."*
 * That is a per-group calculation, not a per-tab one — VS Code recomputes the
 * whole strip whenever a tab is added, removed or renamed, because a name that
 * was unique a moment ago can stop being unique when another file opens.
 *
 * The distinguishing piece is the **shortest trailing run of parent directories
 * that separates the duplicates**, so `src/a/index.ts` and `src/b/index.ts` read
 * `index.ts a` / `index.ts b` rather than two full paths. Only when even the
 * full relative path collides — the same `src/main.ts` in two checkouts of one
 * task — does the repository name get prepended, which is what VS Code's
 * multi-root workspaces do.
 */

export type TabLabel = {
  /** What the strip shows in full contrast. */
  name: string;
  /** Dimmed, right of the name; null when the name alone is unambiguous. */
  description: string | null;
};

/** Path separators are normalised to `/`; an absolute path is split the same way. */
function segmentsOf(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean);
}

function baseName(path: string): string {
  const segments = segmentsOf(path);
  return segments.at(-1) ?? path;
}

/** The relative path a tab points at, without the NUL-packed diff extras. */
function relativePath(tab: ExplorerTab): string {
  return (tab.path ?? "").split("\u0000")[0] ?? "";
}

/**
 * For a group of duplicate names, the shortest parent-directory suffix that is
 * unique inside the group.
 *
 * `parents` are already filename-less; a file at the root has none, and then the
 * only honest description is the empty string — the repository prefix is the
 * caller's fallback.
 */
function distinctSuffixes(parents: string[][]): string[] {
  if (parents.length === 0) return [];
  const deepest = Math.max(...parents.map((parts) => parts.length));
  for (let take = 1; take <= deepest; take += 1) {
    const candidates = parents.map((parts) => parts.slice(-take).join("/"));
    if (new Set(candidates).size === candidates.length) return candidates;
  }
  return parents.map((parts) => parts.join("/"));
}

export function computeTabLabels(
  tabs: readonly ExplorerTab[],
  repoLabel: (repoId: string | null) => string | null = () => null,
): Map<string, TabLabel> {
  const labels = new Map<string, TabLabel>();

  /** Tabs that take part in name disambiguation: everything with a file path. */
  const candidates: { tab: ExplorerTab; name: string; parents: string[] }[] = [];
  for (const tab of tabs) {
    if (tab.kind === "task") {
      labels.set(tab.id, { name: tab.title, description: null });
      continue;
    }
    const path = relativePath(tab);
    if (!path) {
      labels.set(tab.id, { name: tab.title, description: null });
      continue;
    }
    const segments = segmentsOf(path);
    candidates.push({
      tab,
      // A commit tab already carries "file · hash" as its title; that is its
      // identity, and two revisions of one file are never duplicates.
      name: tab.kind === "commit" ? tab.title : baseName(path),
      parents: segments.slice(0, -1),
    });
  }

  const byName = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const bucket = byName.get(candidate.name);
    if (bucket) bucket.push(candidate);
    else byName.set(candidate.name, [candidate]);
  }

  for (const [name, group] of byName) {
    if (group.length === 1) {
      const only = group[0]!;
      labels.set(only.tab.id, { name, description: null });
      continue;
    }

    const descriptions = distinctSuffixes(group.map((candidate) => candidate.parents));
    // Same repository-relative path in two checkouts: directories cannot
    // separate them, so the repository name has to.
    const collisions = new Set<string>();
    const seen = new Set<string>();
    for (const description of descriptions) {
      if (seen.has(description)) collisions.add(description);
      seen.add(description);
    }

    group.forEach((candidate, index) => {
      let description = descriptions[index] ?? "";
      if (!description || collisions.has(description)) {
        const repo = repoLabel(candidate.tab.repoId ?? null);
        const relative = relativePath(candidate.tab);
        description = repo ? `${repo}/${relative}` : relative;
      }
      labels.set(candidate.tab.id, { name, description });
    });
  }

  return labels;
}

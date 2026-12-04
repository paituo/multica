/**
 * Grouping for the Problems panel.
 *
 * gopls answers `textDocument/publishDiagnostics`, which the language client
 * turns into markers; Monaco's marker service is the one place both the
 * editor's squiggles and this list read from, so the list cannot disagree with
 * the gutter. Kept pure — and free of the `monaco` import — so the ordering and
 * counting rules can be tested without booting the editor.
 */

export type ProblemSeverity = "error" | "warning" | "info" | "hint";

/** The subset of `monaco.editor.IMarker` this module needs. */
export type MarkerLike = {
  resource: { toString(): string; fsPath?: string };
  severity: number;
  message: string;
  source?: string;
  code?: string | { value: string };
  startLineNumber: number;
  startColumn: number;
};

export type Problem = {
  /** Absolute path; the panel shortens it for display. */
  path: string;
  severity: ProblemSeverity;
  message: string;
  source: string | null;
  code: string | null;
  /** 1-based, as Monaco reports them. */
  line: number;
  column: number;
};

export type ProblemFile = {
  path: string;
  problems: Problem[];
  /** Per-severity totals, so a collapsed file can still show "2 错 1 警". */
  counts: Record<ProblemSeverity, number>;
};

/**
 * Monaco's `MarkerSeverity` is a bit flag (1 = hint … 8 = error). The two
 * middle values are spelled out rather than derived from a bitmask, because a
 * marker with no severity at all must land on `info`, not on `error`.
 */
export function severityOf(markerSeverity: number): ProblemSeverity {
  if (markerSeverity >= 8) return "error";
  if (markerSeverity >= 4) return "warning";
  if (markerSeverity >= 1) return markerSeverity === 1 ? "hint" : "info";
  return "info";
}

/** A stable sort key that puts errors above warnings inside one file. */
const SEVERITY_RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2, hint: 3 };

function emptyCounts(): Record<ProblemSeverity, number> {
  return { error: 0, warning: 0, info: 0, hint: 0 };
}

/** The file a marker belongs to, as a filesystem path. */
export function markerPath(marker: MarkerLike): string {
  return marker.resource.fsPath ?? marker.resource.toString();
}

/**
 * Files in path order, and inside each file by severity then position.
 *
 * Ordering by severity first is what makes the list usable: a file with one
 * error and forty hints must not open on a hint.
 */
export function groupProblems(markers: readonly MarkerLike[]): ProblemFile[] {
  const byFile = new Map<string, Problem[]>();
  for (const marker of markers) {
    const path = markerPath(marker);
    const problem: Problem = {
      path,
      severity: severityOf(marker.severity),
      message: marker.message,
      source: marker.source ?? null,
      code:
        typeof marker.code === "string"
          ? marker.code
          : marker.code && typeof marker.code === "object"
            ? String(marker.code.value)
            : null,
      line: marker.startLineNumber,
      column: marker.startColumn,
    };
    const bucket = byFile.get(path);
    if (bucket) bucket.push(problem);
    else byFile.set(path, [problem]);
  }

  const files: ProblemFile[] = [];
  for (const [path, problems] of byFile) {
    problems.sort(
      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.line - b.line || a.column - b.column,
    );
    const counts = emptyCounts();
    for (const problem of problems) counts[problem.severity] += 1;
    files.push({ path, problems, counts });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

/** Totals for the rail badge and the panel header. */
export function countProblems(files: readonly ProblemFile[]): Record<ProblemSeverity, number> & { total: number } {
  const counts = emptyCounts();
  for (const file of files) {
    for (const severity of ["error", "warning", "info", "hint"] as const) counts[severity] += file.counts[severity];
  }
  return { ...counts, total: counts.error + counts.warning + counts.info + counts.hint };
}

/**
 * The path as the panel shows it: relative to the workspace when possible, and
 * always with forward slashes — a list of `C:\…` rows reads as noise.
 */
export function displayPath(path: string, root: string | null): string {
  const normalized = path.replace(/\\/g, "/");
  if (!root) return normalized;
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalizedRoot && normalized.startsWith(`${normalizedRoot}/`)) {
    return normalized.slice(normalizedRoot.length + 1);
  }
  return normalized;
}

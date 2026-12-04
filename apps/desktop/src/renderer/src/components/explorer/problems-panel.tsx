import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, CircleDot, XCircle } from "@multica/ui/icons";
import { monaco } from "./monaco-setup";
import { countProblems, displayPath, groupProblems, type MarkerLike, type ProblemFile } from "./problems";
import type { ExplorerStrings } from "./strings";

/**
 * VS Code's Problems view.
 *
 * The diagnostics were already arriving — gopls publishes them and the language
 * client turns them into markers — but nothing consumed them, so a type error
 * existed only as a squiggle under a word the reader had to scroll to. This
 * panel is the missing consumer: the same marker service the editor draws from,
 * grouped by file, clickable back into the editor.
 */

/**
 * The marker service, as React state.
 *
 * Shared by the panel and the rail badge: two independent readers of the same
 * registry would drift by one focus cycle, and the badge disagreeing with the
 * list is exactly the kind of detail that makes a feature look broken.
 */
export function useProblemMarkers(refreshToken: number): readonly MarkerLike[] {
  const [markers, setMarkers] = useState<readonly MarkerLike[]>([]);
  useEffect(() => {
    let alive = true;
    const read = () => {
      if (!alive) return;
      // `getModelMarkers({})` is the whole marker service, including the ones
      // the language client set through the VS Code API shim: both write to the
      // same registry, which is why the list and the squiggles agree.
      setMarkers(monaco.editor.getModelMarkers({}) as unknown as readonly MarkerLike[]);
    };
    read();
    const subscription = monaco.editor.onDidChangeMarkers(() => read());
    return () => {
      alive = false;
      subscription.dispose();
    };
  }, [refreshToken]);
  return markers;
}

export function ProblemsPanel({
  markers,
  root,
  onOpenProblem,
  strings,
}: {
  markers: readonly MarkerLike[];
  /** Absolute workspace root, for shortening the displayed path. */
  root: string | null;
  onOpenProblem: (target: { path: string; line: number; column: number }) => void;
  strings: ExplorerStrings;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const files = useMemo(() => groupProblems(markers), [markers]);
  const totals = countProblems(files);

  const toggle = (path: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (files.length === 0) {
    // Not an error state: a clean workspace is the normal case, and an empty
    // box with no caption reads as "still loading".
    return <p className="px-3 py-4 text-[11px] text-muted-foreground">{strings.problemsEmpty}</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="flex items-center gap-2 px-3 py-1 text-[11px] text-muted-foreground">
        <span className="tabular-nums">{`${totals.error + totals.warning} ${strings.problemCount}`}</span>
        {totals.info + totals.hint > 0 && (
          <span className="tabular-nums text-muted-foreground/70">
            {`+${totals.info + totals.hint} ${strings.problemsInfo}`}
          </span>
        )}
      </p>
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {files.map((file) => (
          <ProblemFileSection
            key={file.path}
            file={file}
            root={root}
            collapsed={collapsed.has(file.path)}
            onToggle={() => toggle(file.path)}
            onOpenProblem={onOpenProblem}
            strings={strings}
          />
        ))}
      </div>
    </div>
  );
}

function ProblemFileSection({
  file,
  root,
  collapsed,
  onToggle,
  onOpenProblem,
  strings,
}: {
  file: ProblemFile;
  root: string | null;
  collapsed: boolean;
  onToggle: () => void;
  onOpenProblem: (target: { path: string; line: number; column: number }) => void;
  strings: ExplorerStrings;
}) {
  return (
    <section>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="flex w-full items-center gap-1 px-2 py-1 text-left text-[12px] hover:bg-accent/60"
      >
        {collapsed ? (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate" title={file.path}>
          {displayPath(file.path, root)}
        </span>
        {/* Counts per severity, so a collapsed file still says what is in it. */}
        {file.counts.error > 0 && (
          <span className="shrink-0 rounded-sm bg-destructive/15 px-1 text-[10px] tabular-nums text-destructive">
            {file.counts.error}
          </span>
        )}
        {file.counts.warning > 0 && (
          <span className="shrink-0 rounded-sm bg-amber-500/15 px-1 text-[10px] tabular-nums text-amber-600 dark:text-amber-400">
            {file.counts.warning}
          </span>
        )}
      </button>
      {!collapsed && (
        <ul>
          {file.problems.map((problem, index) => (
            <li key={`${problem.line}:${problem.column}:${index}`}>
              <button
                type="button"
                onClick={() => onOpenProblem({ path: problem.path, line: problem.line, column: problem.column })}
                className="flex w-full items-start gap-1.5 py-[3px] pl-7 pr-2 text-left text-[12px] hover:bg-accent/60"
                title={`${problem.message}${problem.source ? ` (${problem.source})` : ""}`}
              >
                {problem.severity === "error" ? (
                  <XCircle className="mt-[3px] size-3 shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <CircleDot className="mt-[3px] size-3 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 break-words">{problem.message}</span>
                  <span className="ml-1 shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
                    {`${strings.problemLinePrefix}${problem.line}`}
                    {problem.code ? ` · ${problem.code}` : ""}
                    {problem.source ? ` · ${problem.source}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

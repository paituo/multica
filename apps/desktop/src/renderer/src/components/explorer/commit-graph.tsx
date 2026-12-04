import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, GitBranch } from "@multica/ui/icons";
import type { ExplorerCommit, ExplorerTarget } from "../../../../shared/explorer-api";
import { CommitList, CommitSectionHeader } from "./commit-list";
import type { ExplorerStrings } from "./strings";

type GraphState =
  | { status: "loading" }
  | { status: "ready"; commits: ExplorerCommit[]; branch: string | null; truncated: boolean }
  | { status: "error" };

/**
 * The source-control graph: recent commits, newest first.
 *
 * Not a lane-drawing graph. VS Code's own graph is predominantly a styled list
 * with ref decorations; drawing lanes from `git log --graph` would mean parsing
 * ASCII art, and drawing them from parent links is a layout engine this window
 * does not need. What it does need is the second half of the graph's value —
 * "what did this commit touch" — so a row expands into the file list, and each
 * file opens its diff at that revision.
 *
 * The rows themselves live in `CommitList`: the unpushed and pushed sections
 * above render the same rows over different commit ranges, and one component
 * keeps the three from drifting apart.
 */
export function CommitGraph({
  target,
  repoId = null,
  refreshToken,
  fill = false,
  onOpenCommitFile,
  strings,
}: {
  target: ExplorerTarget;
  /** Repository the graph belongs to; `null` for the target root itself. */
  repoId?: string | null;
  refreshToken: number;
  /**
   * Take the leftover height of the source-control view instead of capping at
   * `max-h-72`.
   *
   * The last repository's graph is the bottom-most thing in the sidebar, so the
   * space under it was dead white. Growing it turns that space into more
   * visible commits, and removes the "half-loaded panel" look without hiding
   * anything.
   */
  fill?: boolean;
  onOpenCommitFile: (rev: ExplorerCommit, path: string) => void;
  strings: ExplorerStrings;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<GraphState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    void window.desktopAPI.explorer.gitLog(target, { limit: 50, repoId }).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setState({ status: "error" });
        return;
      }
      setState({
        status: "ready",
        commits: result.commits,
        branch: result.branch,
        truncated: result.truncated,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [target, repoId, refreshToken]);

  const commits = state.status === "ready" ? state.commits : [];

  return (
    <div
      className={[
        "border-t border-border/60",
        fill ? "flex min-h-0 flex-1 flex-col" : "shrink-0",
      ].join(" ")}
    >
      <CommitSectionHeader
        open={open}
        onToggle={() => setOpen((value) => !value)}
        label={strings.graph}
        trailing={state.status === "ready" ? state.branch : null}
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
      </CommitSectionHeader>

      {open && (
        <div className={fill ? "min-h-0 flex-1 overflow-auto" : "max-h-72 overflow-auto"}>
          {state.status === "loading" && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.loading}</p>
          )}
          {state.status === "error" && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.loadFailed}</p>
          )}
          {state.status === "ready" && commits.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.graphEmpty}</p>
          )}

          {commits.length > 0 && (
            <CommitList
              target={target}
              repoId={repoId}
              commits={commits}
              refreshToken={refreshToken}
              onOpenCommitFile={onOpenCommitFile}
              strings={strings}
            />
          )}

          {state.status === "ready" && state.truncated && (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">{strings.graphMore}</p>
          )}
        </div>
      )}
    </div>
  );
}

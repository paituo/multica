import { useEffect, useState } from "react";
import { ArrowUp, ChevronDown, ChevronRight, Cloud } from "@multica/ui/icons";
import type { ExplorerBranchState, ExplorerCommit, ExplorerTarget } from "../../../../shared/explorer-api";
import { CommitList, CommitSectionHeader } from "./commit-list";
import type { ExplorerStrings } from "./strings";

type State = { status: "loading" } | { status: "ready"; state: ExplorerBranchState } | { status: "error" };

/** How many commits each section asks for; also what "capped" is measured against. */
const LIMIT = 50;

/**
 * "What have I committed that never left this machine, and what is already out
 * there but still only on this branch" — the two questions the plain graph
 * could not answer.
 *
 * Both sections come from one `branchState` call: `git log` cannot say whether a
 * commit was pushed, and running the three ranges separately in the renderer
 * would mean three chances to disagree with each other about the same moment in
 * time.
 *
 * Fetch-free by design. `@{upstream}` is a local ref, so the panel reports the
 * state as of the last fetch and names the upstream instead of blocking on the
 * network — a task window is a read-only view of a checkout, not a git client.
 */
export function BranchCommitSections({
  target,
  repoId = null,
  refreshToken,
  onOpenCommitFile,
  strings,
}: {
  target: ExplorerTarget;
  repoId?: string | null;
  refreshToken: number;
  onOpenCommitFile: (rev: ExplorerCommit, path: string) => void;
  strings: ExplorerStrings;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [unpushedOpen, setUnpushedOpen] = useState(true);
  const [pushedOpen, setPushedOpen] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    void window.desktopAPI.explorer.branchState(target, { limit: LIMIT, repoId }).then((result) => {
      if (cancelled) return;
      setState(result.ok ? { status: "ready", state: result } : { status: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, [target, repoId, refreshToken]);

  if (state.status === "loading") return null;
  if (state.status === "error") {
    return <p className="px-3 py-1 text-[11px] text-muted-foreground">{strings.loadFailed}</p>;
  }

  const branch = state.state;
  // A detached HEAD has no branch to compare with: saying "nothing unpushed"
  // would be a claim about a branch that does not exist.
  if (!branch.branch) return null;

  const hasUpstream = branch.upstream !== null;
  const counts = strings.aheadBehind
    .replace("{ahead}", String(branch.ahead))
    .replace("{behind}", String(branch.behind));
  // The ceiling is this component's own request, so "was this list cut" is
  // answered per section instead of by one flag that cannot say which.
  const capped = (list: ExplorerCommit[]) => list.length >= LIMIT;

  return (
    <div className="shrink-0 border-t border-border/60">
      <CommitSectionHeader
        open={unpushedOpen}
        onToggle={() => setUnpushedOpen((value) => !value)}
        label={strings.unpushedCommits}
        count={branch.ahead}
        trailing={hasUpstream ? counts : strings.noUpstream}
      >
        {unpushedOpen ? (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
      </CommitSectionHeader>

      {unpushedOpen && (
        <div>
          {branch.unpushed.length === 0 ? (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">{strings.noUnpushed}</p>
          ) : (
            <CommitList
              target={target}
              repoId={repoId}
              commits={branch.unpushed}
              refreshToken={refreshToken}
              onOpenCommitFile={onOpenCommitFile}
              strings={strings}
            />
          )}
          {capped(branch.unpushed) && (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">{strings.commitsMore}</p>
          )}
        </div>
      )}

      <div className="border-t border-border/60">
        <CommitSectionHeader
          open={pushedOpen}
          onToggle={() => setPushedOpen((value) => !value)}
          label={strings.pushedCommits}
          count={branch.pushedOnBranch.length}
          trailing={branch.upstream}
        >
          {pushedOpen ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <Cloud className="size-3.5 shrink-0" aria-hidden="true" />
        </CommitSectionHeader>

        {pushedOpen && (
          <div>
            {branch.pushedOnBranch.length === 0 ? (
              <p className="px-3 py-1 text-[11px] text-muted-foreground">
                {hasUpstream ? strings.noPushed : strings.noUpstream}
              </p>
            ) : (
              <CommitList
                target={target}
                repoId={repoId}
                commits={branch.pushedOnBranch}
                refreshToken={refreshToken}
                onOpenCommitFile={onOpenCommitFile}
                strings={strings}
              />
            )}
            {capped(branch.pushedOnBranch) && (
              <p className="px-3 py-1 text-[11px] text-muted-foreground">{strings.commitsMore}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

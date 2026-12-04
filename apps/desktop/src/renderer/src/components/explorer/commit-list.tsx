import { useEffect, useState, type ReactNode } from "react";
import { useLocale } from "@multica/views/i18n";
import type {
  ExplorerCommit,
  ExplorerFileEntry,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import { relativeTime } from "./relative-time";
import type { ExplorerStrings } from "./strings";

type FilesState =
  | { status: "loading" }
  | { status: "ready"; files: ExplorerFileEntry[] }
  | { status: "error" };

/**
 * Totals for a commit's expanded header.
 *
 * Null line counts (a binary file, a mode-only change) are skipped rather than
 * counted as zero: "−0" on a file whose diff git refused to measure would be a
 * number the repository never claimed.
 */
export function commitTotals(files: readonly ExplorerFileEntry[]): {
  files: number;
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions ?? 0;
    deletions += file.deletions ?? 0;
  }
  return { files: files.length, additions, deletions };
}

/**
 * An absolute timestamp in the app locale, for the commit details line.
 *
 * The row's subtitle already carries a relative time ("3 days ago"), which is
 * what a reader wants at a glance; opening the commit is when they want the
 * real one. The year is included because a repository's history spans years and
 * "12/01" would be ambiguous, and the locale is the app's rather than the OS's,
 * for the same reason `relativeTime` takes it.
 *
 * An unparseable date answers empty, like `relativeTime`, so a broken row reads
 * as a missing field rather than as `Invalid Date`.
 */
export function commitDate(iso: string, locale?: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  return new Date(at).toLocaleString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Badge colours by ref kind, mirroring VS Code's graph decorations. */
function refClass(ref: string): string {
  if (ref.startsWith("origin/") || ref.startsWith("upstream/")) {
    return "bg-violet-500/15 text-violet-700 dark:text-violet-300";
  }
  if (ref.includes("/")) return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
  if (/^v?\d+\.\d+/.test(ref)) return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
  return "bg-primary/15 text-primary";
}

/**
 * A list of commits, each row expanding into the files it touched.
 *
 * Extracted from the graph because the source-control view now needs the same
 * rows in three places — the unpushed section, the pushed section and the
 * history below them. Only the loading and the header belong to the caller; the
 * expansion state is per list, so opening a commit in one section cannot leave
 * an unrelated section showing that commit's files.
 */
export function CommitList({
  target,
  repoId = null,
  commits,
  refreshToken,
  onOpenCommitFile,
  strings,
  dense = false,
}: {
  target: ExplorerTarget;
  repoId?: string | null;
  commits: ExplorerCommit[];
  refreshToken: number;
  onOpenCommitFile: (rev: ExplorerCommit, path: string) => void;
  strings: ExplorerStrings;
  /** Drop the outer padding, for lists that already sit inside a padded box. */
  dense?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [files, setFiles] = useState<FilesState>({ status: "loading" });
  const locale = useLocale();

  // Fetch the file list only for the row that is open; collapsing forgets it so
  // a refresh cannot show the previous commit's files.
  useEffect(() => {
    if (!expanded) {
      setFiles({ status: "loading" });
      return;
    }
    let cancelled = false;
    setFiles({ status: "loading" });
    void window.desktopAPI.explorer.commitFiles(target, expanded, { repoId }).then((result) => {
      if (cancelled) return;
      setFiles(result.ok ? { status: "ready", files: result.files } : { status: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, [target, repoId, expanded, refreshToken]);

  // Totals only exist once the file list does; while loading they are zero, and
  // the details line is not rendered at all in that state.
  const totals = commitTotals(files.status === "ready" ? files.files : []);

  return (
    <div className={dense ? "" : "pb-1"}>
      {commits.map((commit) => {
        const isOpen = expanded === commit.hash;
        return (
          <div key={commit.hash}>
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : commit.hash)}
              // eslint-disable-next-line no-restricted-syntax -- the tooltip is the sha plus the commit's own subject: repository data, never UI copy
              title={`${commit.hash}\n${commit.subject}`}
              className="flex w-full items-start gap-2 px-2 py-1 text-left hover:bg-accent/60"
            >
              <span
                className="mt-[5px] size-2 shrink-0 rounded-full border border-foreground/40 bg-background"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-[12px] text-foreground/90">
                    {commit.subject}
                  </span>
                  {commit.refs.slice(0, 2).map((ref) => (
                    <span
                      key={ref}
                      className={`shrink-0 rounded-sm px-1 text-[10px] font-medium ${refClass(ref)}`}
                    >
                      {ref}
                    </span>
                  ))}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {commit.parents.length > 1 ? "merge · " : ""}
                  {commit.author} · {relativeTime(commit.date, locale)}
                </span>
              </span>
            </button>

            {isOpen && (
              <div className="border-l border-border/60 pl-3 ml-3">
                {/*
                 * The commit's own facts, which the collapsed row can only hint
                 * at: it shows the subject and a relative author time, and it
                 * has no room for the parents, the file count or the totals.
                 * VS Code puts the same five fields above a commit's file list.
                 */}
                {files.status === "ready" && (
                  <dl
                    data-commit-details={commit.hash}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-1 py-1 text-[11px] text-muted-foreground"
                  >
                    <div className="flex items-baseline gap-1">
                      <dt>{strings.commitAuthor}</dt>
                      <dd className="text-foreground/80">{commit.author}</dd>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <dt>{strings.commitDate}</dt>
                      <dd
                        className="text-foreground/80"
                        title={commit.date}
                      >
                        {commitDate(commit.date, locale) || "—"}
                      </dd>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <dt>{strings.commitParents}</dt>
                      <dd className="font-mono text-foreground/80">
                        {/* A root commit has no parent; "—" says so instead of
                            an empty gap that looks like a load failure. */}
                        {commit.parents.map((parent) => parent.slice(0, 7)).join(", ") || "—"}
                      </dd>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <dt>{strings.commitChangedFiles}</dt>
                      <dd className="tabular-nums text-foreground/80">
                        {totals.files}
                        <span className="ml-1 text-emerald-600 dark:text-emerald-400">
                          +{totals.additions}
                        </span>
                        <span className="ml-1 text-red-600 dark:text-red-400">
                          −{totals.deletions}
                        </span>
                      </dd>
                    </div>
                  </dl>
                )}
                {files.status === "loading" && (
                  <p className="px-2 py-1 text-[11px] text-muted-foreground">{strings.loading}</p>
                )}
                {files.status === "error" && (
                  <p className="px-2 py-1 text-[11px] text-muted-foreground">{strings.loadFailed}</p>
                )}
                {files.status === "ready" && files.files.length === 0 && (
                  <p className="px-2 py-1 text-[11px] text-muted-foreground">
                    {strings.commitFilesEmpty}
                  </p>
                )}
                {files.status === "ready" &&
                  files.files.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => onOpenCommitFile(commit, file.path)}
                      title={file.path}
                      className="flex w-full items-center gap-1.5 rounded-sm px-1 py-[2px] text-left text-[11px] hover:bg-accent/60"
                    >
                      <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] uppercase text-muted-foreground">
                        {file.status ?? "?"}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-foreground/80">{file.path}</span>
                      {file.additions !== null && file.additions > 0 && (
                        <span className="shrink-0 tabular-nums text-emerald-600 dark:text-emerald-400">
                          +{file.additions}
                        </span>
                      )}
                      {file.deletions !== null && file.deletions > 0 && (
                        <span className="shrink-0 tabular-nums text-red-600 dark:text-red-400">
                          −{file.deletions}
                        </span>
                      )}
                    </button>
                  ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The chevron + icon + label header shared by every commit section. */
export function CommitSectionHeader({
  open,
  onToggle,
  label,
  count,
  trailing,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
  /** Shown as `label (count)`; omitted while the count is unknown. */
  count?: number | null;
  /** Right-aligned context — the upstream name, for the pushed section. */
  trailing?: string | null;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full shrink-0 items-center gap-1.5 px-2 py-1 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-accent/40"
    >
      {children}
      <span className="min-w-0 truncate">
        {label}
        {typeof count === "number" ? ` (${count})` : ""}
      </span>
      {trailing && (
        <span className="ml-auto truncate pl-2 normal-case tracking-normal text-muted-foreground/70">
          {trailing}
        </span>
      )}
    </button>
  );
}

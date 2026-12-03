import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileSearch,
  ListChevronsDownUp,
  ListChevronsUpDown,
  Search,
  SlidersHorizontal,
  X,
} from "@multica/ui/icons";
import type {
  ExplorerRepoEntry,
  ExplorerSearchResult,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import type { ExplorerStrings } from "./strings";

/**
 * The Search view: VS Code's magnifier, one-for-one where it matters.
 *
 * The layout is the same three rows the reader already knows — query, result
 * count, toggles — with the two glob boxes folded behind the sliders button
 * exactly as VS Code hides them behind "…". Results group by file, a file row
 * expands into its matching lines, and clicking a line opens that file at that
 * position.
 *
 * Multi-repository: a task directory routinely holds more than one checkout
 * (the daemon puts one at `workdir/<repo>`), so the search runs once per
 * repository and the sections are merged. With a single repository the header
 * is omitted, matching the file and source-control panels.
 *
 * No replace box. Replacing writes to the working tree, which is a destructive
 * edit this window deliberately does not perform — the IPC channel is read-only
 * by construction. Adding it is a separate decision, not a UI omission.
 */

type RepoResult = {
  repoId: string;
  label: string;
  result: ExplorerSearchResult;
};

type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; repos: RepoResult[] }
  | { status: "error"; message: string };

const DEBOUNCE_MS = 250;
/** Matches rendered per file before the row collapses into a "and N more". */
const VISIBLE_MATCHES_PER_FILE = 20;

export function SearchPanel({
  target,
  repos,
  pending,
  error,
  onOpenMatch,
  strings,
}: {
  target: ExplorerTarget;
  /** Null while the repository list is still being read. */
  repos: ExplorerRepoEntry[] | null;
  pending: boolean;
  /** Set when the repository list itself could not be read. */
  error: string | null;
  onOpenMatch: (repoId: string, path: string, line: number, column: number) => void;
  strings: ExplorerStrings;
}) {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });
  /** Collapsed file groups, by `repoId:path`. Everything starts open. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const term = query.trim();

  useEffect(() => {
    if (!term) {
      setState({ status: "idle" });
      return;
    }
    if (repos === null) return;

    let cancelled = false;
    setState({ status: "loading" });
    const timer = setTimeout(() => {
      void (async () => {
        const results = await Promise.all(
          repos.map(async (repo): Promise<RepoResult | null> => {
            const response = await window.desktopAPI.explorer.search(target, term, {
              repoId: repo.id,
              matchCase,
              wholeWord,
              regex,
              include: include.trim() || undefined,
              exclude: exclude.trim() || undefined,
            });
            if (response.ok) {
              return { repoId: repo.id, label: repo.label, result: response };
            }
            // A bad pattern fails for every repository at once; surfacing it per
            // section would print the same sentence ten times.
            if (response.reason === "invalid-query") throw new Error("invalid-query");
            return null;
          }),
        );
        if (cancelled) return;
        setState({
          status: "ready",
          repos: results.filter((item): item is RepoResult => item !== null),
        });
      })().catch(() => {
        if (!cancelled) setState({ status: "error", message: strings.searchInvalidQuery });
      });
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [target, repos, term, matchCase, wholeWord, regex, include, exclude, strings.searchInvalidQuery]);

  if (error) return <p className="px-3 py-4 text-body text-muted-foreground">{error}</p>;

  const totalMatches =
    state.status === "ready"
      ? state.repos.reduce(
          (sum, item) => sum + item.result.files.reduce((count, file) => count + file.totalMatches, 0),
          0,
        )
      : 0;
  const totalFiles =
    state.status === "ready"
      ? state.repos.reduce((sum, item) => sum + item.result.files.length, 0)
      : 0;
  const showRepoHeaders = (repos?.length ?? 0) > 1;

  const toggleFile = (key: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pt-1">
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-md border border-input bg-background px-1.5 focus-within:ring-1 focus-within:ring-ring">
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={strings.searchPlaceholder}
            aria-label={strings.search}
            spellCheck={false}
            // The panel mounts on first visit, which is either a rail click or
            // Ctrl+Shift+F; in both cases the reader's next keystroke is the
            // query, so the box takes focus.
            autoFocus
            className="min-w-0 flex-1 bg-transparent py-1 text-[12px] outline-none placeholder:text-muted-foreground"
            // Enter re-runs immediately instead of waiting out the debounce.
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={strings.searchClear}
              title={strings.searchClear}
              className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-accent"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowOptions((value) => !value)}
          aria-expanded={showOptions}
          aria-label={strings.searchToggleOptions}
          title={strings.searchToggleOptions}
          className={[
            "shrink-0 rounded p-1 transition-colors",
            showOptions ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent",
          ].join(" ")}
        >
          <SlidersHorizontal className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Toggle row: the three pattern switches first, exactly as VS Code
          orders them (Aa, ab, .*). */}
      <div className="mt-1 flex items-center gap-0.5 px-2">
        {/* The three glyphs below are VS Code's own: "Aa" case, "ab" word,
            ".*" regex. They are symbols, not copy, hence the literal text. */}
        <FlagButton active={matchCase} label={strings.searchMatchCase} onClick={() => setMatchCase((v) => !v)}>
          {"Aa"}
        </FlagButton>
        <FlagButton active={wholeWord} label={strings.searchWholeWord} onClick={() => setWholeWord((v) => !v)}>
          {"ab"}
        </FlagButton>
        <FlagButton active={regex} label={strings.searchRegex} onClick={() => setRegex((v) => !v)}>
          {".*"}
        </FlagButton>
        {state.status === "ready" && (
          <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground">
            {totalMatches} {strings.searchResultsUnit} · {totalFiles} {strings.searchFilesUnit}
          </span>
        )}
      </div>

      {showOptions && (
        <div className="mt-1 flex flex-col gap-1 px-2">
          <GlobInput
            value={include}
            onChange={setInclude}
            label={strings.searchInclude}
            placeholder={strings.searchIncludePlaceholder}
          />
          <GlobInput
            value={exclude}
            onChange={setExclude}
            label={strings.searchExclude}
            placeholder={strings.searchExcludePlaceholder}
          />
        </div>
      )}

      <div className="mt-1 flex items-center gap-0.5 px-2">
        <button
          type="button"
          onClick={() => setCollapsed(new Set())}
          aria-label={strings.searchExpandAll}
          title={strings.searchExpandAll}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ListChevronsUpDown className="size-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => setCollapsed(new Set(allFileKeys(state)))}
          aria-label={strings.searchCollapseAll}
          title={strings.searchCollapseAll}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ListChevronsDownUp className="size-3" aria-hidden="true" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto py-1">
        {state.status === "idle" && (
          <p className="px-3 py-3 text-[11px] leading-5 text-muted-foreground">{strings.searchHint}</p>
        )}
        {state.status === "loading" && (
          <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.searching}</p>
        )}
        {state.status === "error" && (
          <p className="px-3 py-2 text-[11px] text-muted-foreground">{state.message}</p>
        )}
        {state.status === "ready" && totalMatches === 0 && (
          <p className="px-3 py-2 text-[11px] text-muted-foreground">{strings.searchNoResults}</p>
        )}
        {state.status === "ready" &&
          state.repos.map((item) => (
            <section key={item.repoId} data-explorer-search-repo={item.repoId}>
              {showRepoHeaders && (
                <p
                  className="truncate px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
                  title={item.label}
                >
                  {item.label}
                </p>
              )}
              {item.result.files.map((file) => {
                const key = `${item.repoId}:${file.path}`;
                const open = !collapsed.has(key);
                return (
                  <div key={key}>
                    <button
                      type="button"
                      onClick={() => toggleFile(key)}
                      aria-expanded={open}
                      title={file.path}
                      className="flex w-full items-center gap-1.5 px-2 py-[3px] text-left text-[12px] hover:bg-accent/60"
                    >
                      {open ? (
                        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      )}
                      <FileSearch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-foreground/90">{file.path}</span>
                      <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">
                        {file.totalMatches}
                      </span>
                    </button>
                    {open && (
                      <div>
                        {file.matches.slice(0, VISIBLE_MATCHES_PER_FILE).map((match) => (
                          <MatchRow
                            key={`${match.line}:${match.column}`}
                            preview={match.preview}
                            line={match.line}
                            column={match.column}
                            length={match.length}
                            onOpen={() => onOpenMatch(item.repoId, file.path, match.line, match.column)}
                          />
                        ))}
                        {file.matches.length < file.totalMatches && (
                          <p className="px-7 py-0.5 text-[10px] text-muted-foreground">
                            {file.matches.length}/{file.totalMatches}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {item.result.truncated && (
                <p className="px-3 py-1 text-[10px] text-muted-foreground">
                  {item.result.limitHit === "file-size" ? strings.searchSkippedLarge : strings.searchTruncated}
                </p>
              )}
            </section>
          ))}
      </div>
      {/* `pending` only gates the very first read; searching waits for `repos`
          so the panel never queries a list that is still arriving. */}
      {pending && term.length > 0 && (
        <p className="px-3 py-1 text-[10px] text-muted-foreground">{strings.loading}</p>
      )}
    </div>
  );
}

function allFileKeys(state: SearchState): string[] {
  if (state.status !== "ready") return [];
  const keys: string[] = [];
  for (const item of state.repos) {
    for (const file of item.result.files) keys.push(`${item.repoId}:${file.path}`);
  }
  return keys;
}

function FlagButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      className={[
        "rounded px-1 py-0.5 text-[10px] font-medium leading-4 transition-colors",
        active
          ? "bg-primary/15 text-primary ring-1 ring-primary/40"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

function GlobInput({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      title={label}
      className="w-full rounded-md border border-input bg-background px-1.5 py-1 text-[11px] outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

/**
 * One matching line.
 *
 * The hit is cut out of `preview` by its own column/length rather than being
 * re-found with a second regex: the preview is the line as the matcher saw it,
 * so indices line up even when the pattern has capture groups.
 */
function MatchRow({
  preview,
  line,
  column,
  length,
  onOpen,
}: {
  preview: string;
  line: number;
  column: number;
  length: number;
  onOpen: () => void;
}) {
  const start = Math.max(0, column - 1);
  const end = Math.min(preview.length, start + length);
  const before = preview.slice(0, start);
  const hit = preview.slice(start, end);
  const after = preview.slice(end);

  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${line}: ${preview.trim()}`}
      className="flex w-full items-baseline gap-2 pl-7 pr-2 py-[2px] text-left hover:bg-accent/60"
    >
      <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
        {line}
      </span>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre text-[11px] text-foreground/80">
        {before}
        {hit.length > 0 && (
          <mark className="rounded-[2px] bg-amber-300/50 px-0 text-foreground dark:bg-amber-400/30">
            {hit}
          </mark>
        )}
        {after}
      </span>
    </button>
  );
}

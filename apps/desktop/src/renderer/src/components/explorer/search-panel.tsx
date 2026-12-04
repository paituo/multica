import { useCallback, useEffect, useRef, useState } from "react";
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
  ExplorerSearchFile,
  ExplorerSearchResult,
  ExplorerSearchProgress,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import type { ExplorerStrings } from "./strings";
import {
  nextSearchSortMode,
  sortSearchFiles,
  formatElapsed,
  fillTemplate,
  scopedFiles,
  type SearchScope,
  type SearchSortMode,
} from "./search-results";
import { pushSearchHistory, readSearchHistory, stepHistoryIndex, writeSearchHistory } from "./search-history";
import {
  planFile,
  replaceExpression,
  summarisePlans,
  type ReplaceFilePlan,
  type ReplaceOptions,
  type ReplacePlan,
} from "./search-replace";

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
 * Three things this panel does that are about *time*, not layout:
 *
 * - results stream in. The main process runs ripgrep and forwards finished
 *   files as it goes, so a large repository fills the list while the disk is
 *   still being read instead of showing a spinner and then everything at once.
 * - the run is interruptible. One request id per repository, one cancel call:
 *   stopping keeps whatever was already found, because a partial answer to "is
 *   this string anywhere in here" is still an answer.
 * - the box remembers. Terms go into a newest-first list offered on focus.
 *
 * Replace is here too, and it is deliberately slower than VS Code's: the run is
 * *planned* first. Every file is re-read, every recorded hit is checked against
 * the text that is on disk now, and the panel says how many places in how many
 * files will change — with the changed lines — before anything is written. A
 * result list is a snapshot, and the one thing a bulk overwrite must not do is
 * act on a snapshot. Files whose text moved are skipped and counted; the
 * decision itself lives in `search-replace.ts`.
 */

/** One repository's section, live or final. */
type RepoSection = {
  repoId: string;
  label: string;
  files: ExplorerSearchFile[];
  /** Set only when the final result was cut short, or `cancelled`. */
  notice: ExplorerSearchResult["limitHit"] | "cancelled" | null;
  /** Which backend answered; null while the section is still streaming. */
  engine: ExplorerSearchResult["engine"] | null;
  /** True while files are still arriving for this repository. */
  live: boolean;
};

type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "streaming"; repos: RepoSection[] }
  | { status: "ready"; repos: RepoSection[] }
  | { status: "error"; message: string };

const DEBOUNCE_MS = 250;
/** Matches rendered per file before the row collapses into a "and N more". */
const VISIBLE_MATCHES_PER_FILE = 20;

/** Request ids only have to be unique within a session. */
let requestSeq = 0;

export function SearchPanel({
  target,
  repos,
  pending,
  error,
  selection,
  onOpenMatch,
  onFilesChanged,
  strings,
}: {
  target: ExplorerTarget;
  /** Null while the repository list is still being read. */
  repos: ExplorerRepoEntry[] | null;
  pending: boolean;
  /** Set when the repository list itself could not be read. */
  error: string | null;
  /**
   * The file the reader is looking at, for the "仅选中项" scope. Null when the
   * active tab is not a file (a diff, a commit, nothing at all).
   */
  selection?: { repoId: string; path: string } | null;
  onOpenMatch: (repoId: string, path: string, line: number, column: number) => void;
  /**
   * Files on disk changed under the window (a replace run). The window bumps
   * its refresh token, which re-reads the tree and every open viewer.
   */
  onFilesChanged?: () => void;
  strings: ExplorerStrings;
}) {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const [scope, setScope] = useState<SearchScope>("workspace");
  const [sortMode, setSortMode] = useState<SearchSortMode>("path");
  const [state, setState] = useState<SearchState>({ status: "idle" });
  const [history, setHistory] = useState<string[]>(() => readSearchHistory());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [progress, setProgress] = useState<{ files: number; matches: number; elapsedMs: number } | null>(
    null,
  );
  /** Collapsed file groups, by `repoId:path`. Everything starts open. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  // --- Replace ------------------------------------------------------------
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replacement, setReplacement] = useState("");
  /**
   * The planned run, with the exact text to write per file. Holding the text
   * beside the plan is the point: what gets written is what was previewed, even
   * if the pattern or the replacement box changes while the prompt is open.
   */
  const [draft, setDraft] = useState<{
    plan: ReplacePlan;
    writes: Array<{ repoId: string; path: string; text: string }>;
  } | null>(null);
  const [replaceBusy, setReplaceBusy] = useState<"idle" | "planning" | "applying">("idle");
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);

  const term = query.trim();
  const scoped = scope === "selection" && selection !== null;
  /**
   * The scope switch is only meaningful with something selected. Turning it on
   * with nothing selected would produce an empty result set that looks like a
   * broken search, so the switch refuses instead of pretending.
   */
  const scopeAvailable = selection !== null;

  /**
   * The search effect closes over this to cancel what it started. A stable ref
   * rather than state: writing state here would re-run the effect that owns it.
   */
  const inFlight = useRef<string[]>([]);

  useEffect(() => {
    if (!term) {
      setState({ status: "idle" });
      setProgress(null);
      return;
    }
    if (repos === null) return;

    let cancelled = false;
    const streamed = new Map<string, ExplorerSearchFile[]>();
    const byRequest = new Map<string, string>();
    setState({ status: "loading" });
    setProgress(null);

    const unsubscribe = window.desktopAPI.explorer.onSearchProgress?.((tick: ExplorerSearchProgress) => {
      if (cancelled) return;
      const repoId = byRequest.get(tick.requestId);
      if (!repoId) return;
      const repo = repos.find((item) => item.id === repoId);
      if (!repo) return;

      if (tick.batch && tick.batch.length > 0) {
        const list = streamed.get(repoId) ?? [];
        list.push(...tick.batch);
        streamed.set(repoId, list);
        setState({
          status: "streaming",
          repos: [...streamed.entries()].map(([id, files]) => ({
            repoId: id,
            label: repos.find((item) => item.id === id)?.label ?? id,
            files,
            notice: null,
            engine: null,
            live: true,
          })),
        });
      }
      // Aggregate across repositories: the reader asked one question, and four
      // partial counters would be four numbers to add up by hand.
      setProgress({ files: tick.files, matches: tick.matches, elapsedMs: tick.elapsedMs });
    });

    const timer = setTimeout(() => {
      inFlight.current = repos.map(() => `search-${(requestSeq += 1)}`);
      repos.forEach((repo, index) => byRequest.set(inFlight.current[index] ?? "", repo.id));

      // Recorded here, not on keystroke: `history` should hold terms that were
      // actually searched, and the debounce is what decides that.
      setHistory((previous) => {
        const next = pushSearchHistory(previous, term);
        writeSearchHistory(next);
        return next;
      });

      void (async () => {
        const results = await Promise.all(
          repos.map(async (repo, index): Promise<RepoSection | null> => {
            const response = await window.desktopAPI.explorer.search(target, term, {
              repoId: repo.id,
              matchCase,
              wholeWord,
              regex,
              include: include.trim() || undefined,
              exclude: exclude.trim() || undefined,
              files: scopedFiles(scope, repo.id, selection ?? null),
              requestId: inFlight.current[index],
            });
            if (response.ok) {
              return {
                repoId: repo.id,
                label: repo.label,
                files: sortSearchFiles(response.files, sortMode),
                notice: response.cancelled ? "cancelled" : response.limitHit,
                engine: response.engine,
                live: false,
              };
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
          repos: results.filter((item): item is RepoSection => item !== null),
        });
      })().catch(() => {
        if (!cancelled) setState({ status: "error", message: strings.searchInvalidQuery });
      });
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe?.();
      // A search whose result nobody will read is a process nobody needs: stop
      // it instead of letting a 40 000-file scan finish in the background.
      for (const requestId of inFlight.current) {
        void window.desktopAPI.explorer.cancelSearch?.(requestId);
      }
      inFlight.current = [];
    };
  }, [
    target,
    repos,
    term,
    matchCase,
    wholeWord,
    regex,
    include,
    exclude,
    scope,
    sortMode,
    selection,
    strings.searchInvalidQuery,
  ]);

  const cancel = useCallback(() => {
    for (const requestId of inFlight.current) {
      void window.desktopAPI.explorer.cancelSearch?.(requestId);
    }
  }, []);

  if (error) return <p className="px-3 py-4 text-body text-muted-foreground">{error}</p>;

  const sections = state.status === "ready" || state.status === "streaming" ? state.repos : [];
  const totalMatches = sections.reduce(
    (sum, item) => sum + item.files.reduce((count, file) => count + file.totalMatches, 0),
    0,
  );
  const totalFiles = sections.reduce((sum, item) => sum + item.files.length, 0);
  const showRepoHeaders = (repos?.length ?? 0) > 1;
  const running = state.status === "loading" || state.status === "streaming";

  const replaceOptions: ReplaceOptions = { term, replacement, matchCase, wholeWord, regex };
  const replaceUsable = term.length > 0 && replaceExpression(replaceOptions) !== null;

  /**
   * Read every file that has a hit and work out what would change.
   *
   * Nothing is written here. The one question this answers is "what am I about
   * to overwrite", and it can only be answered from the disk as it is now, not
   * from the result list.
   */
  const planReplace = async () => {
    if (!replaceUsable || replaceBusy !== "idle") return;
    setReplaceBusy("planning");
    setReplaceNotice(null);
    const plans: ReplaceFilePlan[] = [];
    const writes: Array<{ repoId: string; path: string; text: string }> = [];
    for (const section of sections) {
      for (const file of section.files) {
        const read = await window.desktopAPI.explorer.readFile(target, file.path, {
          repoId: section.repoId,
        });
        if (!read.ok || read.content.kind !== "text") continue;
        const { plan, next } = planFile(
          section.repoId,
          file.path,
          read.content.text,
          file.matches,
          replaceOptions,
        );
        if (plan.status === "unchanged") continue;
        plans.push(plan);
        if (next !== null) writes.push({ repoId: section.repoId, path: file.path, text: next });
      }
    }
    setDraft({ plan: summarisePlans(plans), writes });
    setReplaceBusy("idle");
  };

  const applyReplace = async () => {
    if (!draft || replaceBusy !== "idle") return;
    setReplaceBusy("applying");
    let written = 0;
    let failed = 0;
    for (const write of draft.writes) {
      const saved = await window.desktopAPI.explorer.writeFile(target, write.path, write.text, {
        repoId: write.repoId,
      });
      if (saved.ok) written += 1;
      else failed += 1;
    }
    const parts = [
      fillTemplate(strings.replaceDone, { count: draft.plan.totalMatches, files: written }),
    ];
    if (draft.plan.staleFiles > 0) {
      parts.push(fillTemplate(strings.replaceSkipped, { count: draft.plan.staleFiles }));
    }
    if (failed > 0) parts.push(strings.applyEditFailed);
    setReplaceNotice(parts.join(" · "));
    setDraft(null);
    setReplaceBusy("idle");
    onFilesChanged?.();
  };

  const toggleFile = (key: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const acceptHistory = (value: string) => {
    setQuery(value);
    setHistoryIndex(-1);
    setHistoryOpen(false);
  };

  const historyVisible = historyOpen && history.length > 0;
  const highlight = historyIndex >= 0 && historyIndex < history.length ? historyIndex : -1;

  const onQueryKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (historyVisible && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setHistoryIndex((index) =>
        stepHistoryIndex(index, event.key === "ArrowDown" ? 1 : -1, history.length),
      );
      return;
    }
    if (historyVisible && event.key === "Escape") {
      event.preventDefault();
      setHistoryOpen(false);
      setHistoryIndex(-1);
      return;
    }
    if (event.key === "Enter") {
      // Enter takes the highlighted suggestion when there is one; otherwise it
      // re-runs immediately instead of waiting out the debounce.
      const picked = highlight >= 0 ? history[highlight] : undefined;
      setHistoryOpen(false);
      setHistoryIndex(-1);
      if (picked !== undefined && picked !== query) {
        setQuery(picked);
        return;
      }
      event.currentTarget.blur();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pt-1">
        <div className="relative flex min-w-0 flex-1 items-center gap-1 rounded-md border border-input bg-background px-1.5 focus-within:ring-1 focus-within:ring-ring">
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHistoryIndex(-1);
            }}
            onFocus={() => setHistoryOpen(true)}
            // A blur hides the list, but only after the click that picks an
            // entry has been handled — hence the timeout rather than a plain
            // `setHistoryOpen(false)`.
            onBlur={() => setTimeout(() => setHistoryOpen(false), 120)}
            onKeyDown={onQueryKeyDown}
            placeholder={strings.searchPlaceholder}
            aria-label={strings.search}
            spellCheck={false}
            // The panel mounts on first visit, which is either a rail click or
            // Ctrl+Shift+F; in both cases the reader's next keystroke is the
            // query, so the box takes focus.
            autoFocus
            className="min-w-0 flex-1 bg-transparent py-1 text-[12px] outline-none placeholder:text-muted-foreground"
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
          {historyVisible && (
            <ul
              className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-auto rounded-md border border-input bg-popover py-1 shadow-md"
              role="listbox"
              aria-label={strings.searchHistory}
              data-explorer-search-history=""
            >
              {history.map((item, index) => (
                <li key={item}>
                  <button
                    type="button"
                    // `onMouseDown` beats the input's blur, so the pick lands
                    // before the list is hidden.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      acceptHistory(item);
                    }}
                    role="option"
                    aria-selected={index === highlight}
                    className={[
                      "flex w-full items-center gap-1.5 px-2 py-1 text-left text-[11px]",
                      index === highlight ? "bg-accent text-foreground" : "hover:bg-accent/60",
                    ].join(" ")}
                  >
                    <Search className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{item}</span>
                  </button>
                </li>
              ))}
            </ul>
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

      {/* Replace row. Hidden behind the chevron because most searches never
          replace anything, and one extra box above the results costs a row of
          vertical space in a narrow sidebar. */}
      <div className="mt-1 flex items-center gap-1 px-2">
        <button
          type="button"
          onClick={() => {
            setReplaceOpen((value) => !value);
            setDraft(null);
            setReplaceNotice(null);
          }}
          aria-expanded={replaceOpen}
          aria-label={strings.replaceToggle}
          title={strings.replaceToggle}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {replaceOpen ? (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5" aria-hidden="true" />
          )}
        </button>
        {replaceOpen ? (
          <>
            <input
              value={replacement}
              onChange={(event) => {
                setReplacement(event.target.value);
                setDraft(null);
              }}
              placeholder={strings.replaceWith}
              aria-label={strings.replaceWith}
              spellCheck={false}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 py-1 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
            />
            <button
              type="button"
              onClick={() => void planReplace()}
              disabled={!replaceUsable || replaceBusy !== "idle"}
              title={strings.replaceAll}
              data-replace-all=""
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-4 text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              {replaceBusy === "planning" ? strings.searching : strings.replaceAll}
            </button>
          </>
        ) : (
          <span className="truncate text-[11px] text-muted-foreground">{strings.replaceHint}</span>
        )}
      </div>

      {replaceNotice && (
        <p className="px-3 py-1 text-[11px] text-muted-foreground" data-replace-notice="">
          {replaceNotice}
        </p>
      )}

      {draft && (
        <ReplacePreview
          draft={draft}
          busy={replaceBusy}
          onApply={() => void applyReplace()}
          onCancel={() => setDraft(null)}
          strings={strings}
        />
      )}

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
        <button
          type="button"
          onClick={() => {
            if (!scopeAvailable) return;
            setScope((value) => (value === "workspace" ? "selection" : "workspace"));
          }}
          aria-pressed={scoped}
          aria-label={scoped ? strings.searchScopeFile : strings.searchScopeAll}
          title={scopeAvailable ? undefined : strings.searchScopeEmpty}
          disabled={!scopeAvailable}
          className={[
            "ml-1 rounded px-1 py-0.5 text-[10px] font-medium leading-4 transition-colors",
            scoped
              ? "bg-primary/15 text-primary ring-1 ring-primary/40"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
            scopeAvailable ? "" : "cursor-not-allowed opacity-40",
          ].join(" ")}
        >
          {scoped ? strings.searchScopeFile : strings.searchScopeAll}
        </button>
        {(state.status === "ready" || state.status === "streaming") && (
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

      {running && (
        <div className="mt-1 flex items-center gap-2 px-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate tabular-nums" data-explorer-search-progress="">
            {strings.searching}
            {progress && (
              <>
                {" · "}
                {fillTemplate(strings.searchProgress, {
                  files: progress.files,
                  ms: formatElapsed(progress.elapsedMs),
                })}
                {" · "}
                {progress.matches} {strings.searchResultsUnit}
              </>
            )}
          </span>
          <button
            type="button"
            onClick={cancel}
            aria-label={strings.searchCancel}
            title={strings.searchCancel}
            className="shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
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
        <button
          type="button"
          onClick={() => setSortMode((mode) => nextSearchSortMode(mode))}
          aria-label={sortMode === "path" ? strings.searchSortByPath : strings.searchSortByCount}
          title={sortMode === "path" ? strings.searchSortByPath : strings.searchSortByCount}
          aria-pressed={sortMode === "matches"}
          className={[
            "ml-auto rounded px-1 py-0.5 text-[10px] leading-4 transition-colors",
            sortMode === "matches"
              ? "bg-primary/15 text-primary ring-1 ring-primary/40"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          ].join(" ")}
        >
          {sortMode === "path" ? strings.searchSortByPath : strings.searchSortByCount}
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
        {sections.map((item) => (
          <section key={item.repoId} data-explorer-search-repo={item.repoId}>
            {showRepoHeaders && (
              <p
                className="truncate px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
                title={item.label}
              >
                {item.label}
              </p>
            )}
            {item.files.map((file) => {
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
            {item.notice === "cancelled" && (
              <p className="px-3 py-1 text-[10px] text-muted-foreground">{strings.searchCancelled}</p>
            )}
            {item.notice !== null && item.notice !== "cancelled" && (
              <p className="px-3 py-1 text-[10px] text-muted-foreground">
                {item.notice === "file-size" ? strings.searchSkippedLarge : strings.searchTruncated}
              </p>
            )}
          </section>
        ))}
        {/* Which engine answered is not a debug detail: without ripgrep a big
            repository is noticeably slower, and a reader deserves to know why
            rather than guess that the app got worse. */}
        {sections.some((item) => item.engine === "node") && (
          <p className="px-3 py-1 text-[10px] text-muted-foreground">{strings.searchRipgrepOff}</p>
        )}
      </div>
      {/* `pending` only gates the very first read; searching waits for `repos`
          so the panel never queries a list that is still arriving. */}
      {pending && term.length > 0 && (
        <p className="px-3 py-1 text-[10px] text-muted-foreground">{strings.loading}</p>
      )}
    </div>
  );
}

/**
 * What the replace run would do, before it does it.
 *
 * A confirmation dialog would hide the one thing worth reading. So the plan is
 * an inline panel: the counts, and for each file the first few lines it would
 * change, shown as `before` over `after`. Cancelling costs one click and
 * nothing else.
 */
function ReplacePreview({
  draft,
  busy,
  onApply,
  onCancel,
  strings,
}: {
  draft: { plan: ReplacePlan; writes: Array<{ repoId: string; path: string; text: string }> };
  busy: "idle" | "planning" | "applying";
  onApply: () => void;
  onCancel: () => void;
  strings: ExplorerStrings;
}) {
  const { plan } = draft;
  const nothing = plan.totalFiles === 0;
  return (
    <div
      className="mx-2 mt-1 rounded-md border border-border bg-surface-raised px-2 py-1.5 text-[11px]"
      data-replace-preview=""
    >
      <p className="text-foreground/90">
        {nothing
          ? strings.replaceNothing
          : fillTemplate(strings.replaceConfirm, { count: plan.totalMatches })}
      </p>
      {plan.staleFiles > 0 && (
        <p className="mt-0.5 text-muted-foreground">
          {fillTemplate(strings.replaceSkipped, { count: plan.staleFiles })}
        </p>
      )}
      <div className="mt-1 max-h-40 overflow-auto">
        {plan.files.map((file) => (
          <div key={`${file.repoId}:${file.path}`} className="mt-1 first:mt-0">
            <p className="truncate text-muted-foreground" title={file.path}>
              {file.path}
              {file.status === "apply" && (
                <span className="ml-1 tabular-nums">· {file.count}</span>
              )}
              {file.status === "stale" && (
                <span className="ml-1 text-amber-600 dark:text-amber-400">
                  · {strings.replaceStale}
                </span>
              )}
            </p>
            {file.lines.map((line) => (
              <div key={line.line} className="pl-2">
                <p className="truncate text-muted-foreground line-through" title={line.before}>
                  {line.before.trim()}
                </p>
                <p className="truncate text-foreground/90" title={line.after}>
                  {line.after.trim()}
                </p>
              </div>
            ))}
          </div>
        ))}
        {plan.previewTruncated && (
          <p className="mt-1 text-muted-foreground">{strings.replaceMoreFiles}</p>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-1">
        {!nothing && (
          <button
            type="button"
            onClick={onApply}
            disabled={busy !== "idle"}
            data-replace-confirm=""
            className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {busy === "applying" ? strings.searching : strings.replaceAll}
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {strings.entryPromptCancel}
        </button>
      </div>
    </div>
  );
}

function allFileKeys(state: SearchState): string[] {
  if (state.status !== "ready" && state.status !== "streaming") return [];
  const keys: string[] = [];
  for (const item of state.repos) {
    for (const file of item.files) keys.push(`${item.repoId}:${file.path}`);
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

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Columns2, Copy, Rows3, WrapText } from "@multica/ui/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@multica/ui/components/ui/context-menu";
import type { ExplorerFilePair } from "../../../../shared/explorer-api";
import { SPLIT_MIN_WIDTH, useExplorerViewPrefs } from "@/stores/explorer-view-prefs";
import { CodeToolbar } from "./code-toolbar";
import { BASE_EDITOR_OPTIONS, currentThemeName, languageFor, monaco, ready } from "./monaco-setup";
import type { ExplorerStrings } from "./strings";
import { useCtrlWheelZoom } from "./use-ctrl-wheel-zoom";
import { useElementSize } from "./use-element-size";
import { useMonacoTheme } from "./use-monaco-theme";

/**
 * Diff surface, rendered by Monaco's diff editor.
 *
 * The hand-written renderer this replaces only ever had a unified patch, so
 * "collapse unchanged lines", "expand a block" and "search inside the diff" were
 * not implementable — there was nothing to expand and nothing to search. Monaco
 * takes two documents instead, the same model VS Code uses, so those behaviours
 * come from the same engine rather than being imitated:
 *
 *   Unified / Split   → `renderSideBySide`
 *   Hide whitespace   → `ignoreTrimWhitespace`
 *   Expand by block   → `hideUnchangedRegions` + its native reveal buttons
 *   Find in diff      → the built-in find widget (Ctrl+F)
 *
 * What stays ours: the toolbar, Ctrl+wheel zoom, F7 navigation, the context
 * menu, and the theme, so the window keeps its palette instead of looking like
 * an embedded IDE.
 */

/** VS Code's own defaults for the collapsed bands. */
const UNCHANGED_REGION = {
  contextLineCount: 3,
  minimumLineCount: 8,
  revealLineCount: 20,
} as const;

/**
 * `hideOriginalLineNumbers` exists in monaco 0.58
 * (`esm/vs/editor/browser/widget/diffEditor/diffEditorOptions.js`, default
 * `false`) but has not reached the published typings, hence the cast.
 *
 * It matters: in inline view with the default, Monaco reserves a ~20 px strip
 * for the original editor and lets *both* gutters print, so every unchanged row
 * reads "147147". Turning it on collapses that strip to zero width, which is
 * what VS Code's inline diff looks like. It has to be pushed **both ways**:
 * setting it only when switching to inline left the split view with the
 * original gutter hidden for the rest of the session.
 */
function originalGutter(inline: boolean): monaco.editor.IDiffEditorOptions {
  return { hideOriginalLineNumbers: inline } as unknown as monaco.editor.IDiffEditorOptions;
}

export function DiffView({
  pair,
  path,
  visible = true,
  strings,
}: {
  pair: ExplorerFilePair;
  path?: string;
  /**
   * False while this tab sits in the background (`display: none`). Monaco
   * measures zero for a hidden container, so the diff is re-laid out the moment
   * the tab comes back rather than being left with a 0 × 0 viewport.
   */
  visible?: boolean;
  strings: ExplorerStrings;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<monaco.editor.ITextModel[]>([]);
  const modelSeq = useRef(0);
  /** See `FileViewer`: the editor cannot exist before the service graph is up. */
  const [monacoReady, setMonacoReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void ready.then(() => {
      if (alive) setMonacoReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const fontSize = useExplorerViewPrefs((pref) => pref.codeFontSize);
  const wordWrap = useExplorerViewPrefs((pref) => pref.wordWrap);
  const zoomCode = useExplorerViewPrefs((pref) => pref.zoomCode);
  const layoutPref = useExplorerViewPrefs((pref) => pref.diffLayout);
  const ignoreTrimWhitespace = useExplorerViewPrefs((pref) => pref.ignoreTrimWhitespace);
  const collapseUnchanged = useExplorerViewPrefs((pref) => pref.collapseUnchanged);
  const toggleDiffLayout = useExplorerViewPrefs((pref) => pref.toggleDiffLayout);
  const toggleWordWrap = useExplorerViewPrefs((pref) => pref.toggleWordWrap);
  const toggleIgnoreTrimWhitespace = useExplorerViewPrefs((pref) => pref.toggleIgnoreTrimWhitespace);
  const toggleCollapseUnchanged = useExplorerViewPrefs((pref) => pref.toggleCollapseUnchanged);

  const { width } = useElementSize(hostRef);
  // VS Code calls this `useInlineViewWhenSpaceIsLimited`; two 200 px columns are
  // not a diff anyone can read.
  const splitViable = width === 0 || width >= SPLIT_MIN_WIDTH;
  const layout = layoutPref === "split" && splitViable ? "split" : "inline";

  const [changeCount, setChangeCount] = useState(0);
  /** Which change the caret is in; -1 when there is none (or before any jump). */
  const [changeIndex, setChangeIndex] = useState(-1);

  const renderable = pair.problem === null;
  const empty = pair.original.length === 0 && pair.modified.length === 0;
  useCtrlWheelZoom(hostRef, zoomCode, renderable);

  // --- editor lifecycle ----------------------------------------------------

  useEffect(() => {
    const host = hostRef.current;
    // The host div only exists once the pair is renderable and not empty, so the
    // editor has to be created *when it appears*, not merely when Monaco is
    // ready: a tab that first showed "binary" and later got a text pair used to
    // stay blank forever, because `monacoReady` never changed again.
    if (!monacoReady || !renderable || empty || !host) return;

    const editor = monaco.editor.createDiffEditor(host, {
      ...BASE_EDITOR_OPTIONS,
      theme: currentThemeName(),
      renderSideBySide: true,
      originalEditable: false,
      renderIndicators: true,
      renderOverviewRuler: true,
      diffAlgorithm: "advanced",
      // Monaco's default and VS Code's default: a line that only differs in
      // trailing whitespace is not a change.
      ignoreTrimWhitespace: true,
      enableSplitViewResizing: true,
    });
    editorRef.current = editor;

    return () => {
      editor.dispose();
      editorRef.current = null;
      for (const model of modelsRef.current) model.dispose();
      modelsRef.current = [];
    };
  }, [monacoReady, renderable, empty]);

  // Two documents, re-created whenever the pair changes. A disposed model must
  // never be the editor's current model, so the swap happens before the old
  // ones are released.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !renderable) return;

    const seq = (modelSeq.current += 1);
    const originalModel = monaco.editor.createModel(
      pair.original,
      languageFor(pair.originalPath),
      monaco.Uri.parse(`inmemory://o/${seq}/${encodeURIComponent(baseName(pair.originalPath))}`),
    );
    const modifiedModel = monaco.editor.createModel(
      pair.modified,
      languageFor(pair.modifiedPath),
      monaco.Uri.parse(`inmemory://m/${seq}/${encodeURIComponent(baseName(pair.modifiedPath))}`),
    );
    editor.setModel({ original: originalModel, modified: modifiedModel });

    const previous = modelsRef.current;
    modelsRef.current = [originalModel, modifiedModel];
    for (const model of previous) model.dispose();
  }, [pair, renderable, monacoReady]);

  // Options are pushed rather than re-creating the editor: `updateOptions` keeps
  // scroll position, selection and the find widget alive across a toggle.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.updateOptions({
      renderSideBySide: layout === "split",
      wordWrap: wordWrap ? "on" : "off",
      fontSize,
      ignoreTrimWhitespace,
      ...originalGutter(layout === "inline"),
      hideUnchangedRegions: {
        enabled: collapseUnchanged,
        ...UNCHANGED_REGION,
      },
    });
  }, [layout, wordWrap, fontSize, ignoreTrimWhitespace, collapseUnchanged]);

  // The window follows the app theme through `html.dark`; Monaco is told to
  // follow rather than being re-created.
  useMonacoTheme();

  // `automaticLayout` is a ResizeObserver, and a `display: none` element
  // reports a zero-size box: the diff would come back from a background tab
  // laid out at 0 px wide. Re-measuring on activation is one call.
  useEffect(() => {
    if (visible) editorRef.current?.layout();
  }, [visible]);

  // --- change navigation ---------------------------------------------------

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const sync = () => {
      // `getLineChanges` is null until Monaco has computed the diff; treating
      // that as "0 changes" is what left the counter at 0 for the whole
      // session, because the effect never ran again once the editor existed.
      const changes = editor.getLineChanges();
      setChangeCount(changes?.length ?? 0);
      setChangeIndex(changeUnderCaret(editor, changes));
    };
    sync();
    const diffSubscription = editor.onDidUpdateDiff(sync);
    // The caret moves without the diff changing (a click, or `goToDiff`), and
    // the "3 / 12" counter has to follow it.
    const cursorSubscription = editor
      .getModifiedEditor()
      .onDidChangeCursorPosition(() => setChangeIndex(changeUnderCaret(editor, editor.getLineChanges())));
    return () => {
      diffSubscription.dispose();
      cursorSubscription.dispose();
    };
    // `monacoReady`/`empty` re-run this once the editor actually exists: on the
    // first pass the creation effect has not produced one yet.
  }, [pair, renderable, monacoReady, empty]);

  const goToDiff = useCallback((direction: "next" | "previous") => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.goToDiff(direction);
    setChangeIndex(changeUnderCaret(editor, editor.getLineChanges()));
  }, []);

  // F7 / Shift+F7 is VS Code's next/previous change; Alt+↑/↓ is what most
  // editors also accept for the same pair. This is its own BrowserWindow, so
  // there is no clash with the main app's shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // Monaco keeps its input in a hidden `<textarea class="inputarea">`, so
      // "the target is a textarea" is true whenever the editor has focus — the
      // guard used to swallow F7 exactly where it is most needed. Only inputs
      // outside the editor (the toolbar's) keep their keys.
      const inEditor = target !== null && (hostRef.current?.contains(target) ?? false);
      if (!inEditor && target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!inEditor && target?.isContentEditable) return;

      if (event.key === "F7") {
        event.preventDefault();
        goToDiff(event.shiftKey ? "previous" : "next");
        return;
      }
      if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        // Alt+↑/↓ is also the browser's "move line" in Monaco, so the event has
        // to be stopped before the editor sees it — hence the capture phase.
        event.preventDefault();
        event.stopPropagation();
        goToDiff(event.key === "ArrowUp" ? "previous" : "next");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [goToDiff]);

  // --- render --------------------------------------------------------------

  if (pair.problem !== null) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <CodeToolbar strings={strings} />
        <div className="flex flex-1 items-center justify-center p-6 text-body text-muted-foreground">
          {pair.problem === "binary" ? strings.binary : strings.tooLarge}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <CodeToolbar
        strings={strings}
        layoutToggle={{ layout, splitViable }}
        leading={
          <div className="flex items-center gap-1">
            <div className="flex items-center rounded-md border border-border/70 bg-background">
              <button
                type="button"
                onClick={() => goToDiff("previous")}
                disabled={changeCount === 0}
                title={strings.previousChange}
                aria-label={strings.previousChange}
                className="rounded-l-[5px] p-1 text-foreground/80 hover:bg-accent disabled:pointer-events-none disabled:opacity-35"
              >
                <ChevronUp className="size-3.5" aria-hidden="true" />
              </button>
              <span className="h-4 w-px bg-border/70" aria-hidden="true" />
              <button
                type="button"
                onClick={() => goToDiff("next")}
                disabled={changeCount === 0}
                title={strings.nextChange}
                aria-label={strings.nextChange}
                className="rounded-r-[5px] p-1 text-foreground/80 hover:bg-accent disabled:pointer-events-none disabled:opacity-35"
              >
                <ChevronDown className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            {/*
             * "第 3 / 12 处" instead of a bare count: the toolbar is the only
             * place that says where in the file the reader is, and "12 处变更"
             * alone answered "how many" but not "which one".
             */}
            <span className="tabular-nums text-foreground/80" aria-live="polite">
              {changeCount === 0
                ? `0 ${strings.changesUnit}`
                : `${Math.max(1, changeIndex + 1)} / ${changeCount} ${strings.changesUnit}`}
            </span>
          </div>
        }
      />

      <ContextMenu>
        <ContextMenuTrigger className="relative min-h-0 flex-1" render={<div />}>
          {empty ? (
            <div className="flex h-full items-center justify-center p-6 text-body text-muted-foreground">
              {strings.diffEmpty}
            </div>
          ) : (
            // Monaco measures its own container and re-lays out through
            // `automaticLayout`, so no width is injected here.
            <div ref={hostRef} className="h-full w-full" data-diff-host="monaco" />
          )}
        </ContextMenuTrigger>

        <ContextMenuContent>
          <ContextMenuItem onClick={toggleDiffLayout} disabled={layoutPref === "split" && !splitViable}>
            {layout === "split" ? <Rows3 /> : <Columns2 />}
            {layout === "split" ? strings.inlineView : strings.sideBySide}
          </ContextMenuItem>
          <ContextMenuItem onClick={toggleWordWrap}>
            <WrapText />
            {strings.wordWrap}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={toggleIgnoreTrimWhitespace}>
            {strings.ignoreWhitespace}
          </ContextMenuItem>
          <ContextMenuItem onClick={toggleCollapseUnchanged}>
            {strings.collapseUnchanged}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={!path}
            onClick={() => {
              if (path) void navigator.clipboard.writeText(path);
            }}
          >
            <Copy />
            {strings.copyPath}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}

function baseName(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(index + 1) : path;
}

/**
 * Index of the change block the caret sits in.
 *
 * Monaco exposes the blocks (`getLineChanges`) and the caret, but not "which
 * block am I in" — `goToDiff` returns nothing. The comparison is on the
 * modified side because that is where the caret lives in both layouts. A caret
 * between two blocks reports the block above it, which is what makes the
 * counter read "3 / 12" after jumping to the third.
 */
function changeUnderCaret(
  editor: monaco.editor.IStandaloneDiffEditor,
  changes: readonly monaco.editor.ILineChange[] | null,
): number {
  if (!changes || changes.length === 0) return -1;
  const line = editor.getModifiedEditor().getPosition()?.lineNumber ?? 1;
  for (let index = 0; index < changes.length; index += 1) {
    const change = changes[index];
    if (!change) continue;
    const start = change.modifiedStartLineNumber;
    const end = change.modifiedEndLineNumber || start;
    if (line <= end) return index;
  }
  return changes.length - 1;
}

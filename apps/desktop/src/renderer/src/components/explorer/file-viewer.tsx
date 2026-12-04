import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Code, Component, Copy, CornerDownRight, Eye, ExternalLink, Search, Type } from "@multica/ui/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@multica/ui/components/ui/context-menu";
import { Markdown } from "@multica/ui/markdown";
import { useLocale } from "@multica/views/i18n";
import type {
  ExplorerBlameLine,
  ExplorerExternalOrigin,
  ExplorerTarget,
} from "../../../../shared/explorer-api";
import type { LspFailureReason } from "../../../../shared/lsp-api";
import { DEFAULT_CODE_FONT_SIZE, useExplorerViewPrefs } from "@/stores/explorer-view-prefs";
import { Breadcrumbs } from "./breadcrumbs";
import { CodeToolbar } from "./code-toolbar";
import { symbolChainAt } from "./document-symbols";
import { fileSurfaceFor, hasSourceMode, isMediaSurface } from "./file-kind";
import { FileStage } from "./file-stage";
import { GotoLineBar } from "./goto-line-bar";
import { lspEditorOptions } from "./lsp-editor-options";
import { BASE_EDITOR_OPTIONS, currentThemeName, languageFor, monaco, ready } from "./monaco-setup";
import { type LspConnection, connectLanguageServer, releaseLanguageServer } from "./lsp-client";
import { EntryPrompt } from "./entry-prompt";
import { writeFailureText } from "./entry-ops";
import {
  applyWorkspaceEditToDisk,
  type LspWorkspaceEdit,
} from "./workspace-edit";
import { outlineFromText } from "./outline-from-text";
import { useDocumentSymbols } from "./use-document-symbols";
import { PreviewFindBar } from "./preview-find-bar";
import { useHighlightMatches, usePreviewMatches } from "./preview-find";
import { ReferencesPicker, type ReferenceItem } from "./references-picker";
import { blameHover, formatBlameLine, linesWithin } from "./inline-blame";
import "./preview-find.css";
import "./definition-link.css";
import "./inline-blame.css";
import type { ExplorerStrings } from "./strings";
import { useCtrlWheelZoom } from "./use-ctrl-wheel-zoom";
import { useMonacoTheme } from "./use-monaco-theme";

type ViewerState =
  | { status: "loading" }
  | { status: "text"; text: string }
  | { status: "note"; message: string }
  | { status: "error"; message: string };

/**
 * Visual gutter inside the preview, in unscaled pixels. Divided by the zoom
 * ratio at render time so the margin looks the same at every font size.
 */
const PREVIEW_GUTTER_PX = 32;

/**
 * Documents above this size are not pre-rendered in the background: the idle
 * pass would block the window for longer than the wait it saves.
 */
const PRERENDER_MAX_CHARS = 200_000;

/**
 * Read-only text viewer, on Monaco.
 *
 * The hand-written line renderer this replaces could only show monochrome text:
 * it had no grammar, no find, no caret. Monaco brings the whole VS Code text
 * surface for free — syntax highlighting for the ~50 languages already mapped
 * in `languageFor`, `Ctrl+F`, bracket matching, sticky-free scrolling — and,
 * because it virtualises lines, the old 5 000-line render cap is gone: a 60 k
 * line file is one viewport of DOM nodes, not 60 k.
 *
 * Markdown gets a second face: `Ctrl+Shift+V` (or the toolbar switch) renders it
 * through the app's own `Markdown` component, so a `.md` in a task reads the way
 * the same file reads in an issue description.
 */
export function FileViewer({
  target,
  repoId = null,
  path,
  external = null,
  revealLine = null,
  revealColumn = null,
  refreshToken,
  visible,
  strings,
  onOpenLocation,
  onFilesChanged,
}: {
  target: ExplorerTarget;
  /** Repository the file lives in; `null` for the target root itself. */
  repoId?: string | null;
  path: string;
  /**
   * Set when the file came from outside the task directory — the standard
   * library or a module, reached by a symbol jump. `path` is then absolute and
   * is read through `readExternal` instead of `readFile`.
   */
  external?: { origin: ExplorerExternalOrigin } | null;
  /**
   * Caret position to jump to, 1-based, from a search hit. Null for a plain
   * open, which must not move the reader's caret.
   */
  revealLine?: number | null;
  revealColumn?: number | null;
  refreshToken: number;
  /**
   * False while this tab is in the background (`display: none`). Monaco cannot
   * measure a hidden container, so the editor is laid out again on return.
   */
  visible: boolean;
  strings: ExplorerStrings;
  /**
   * Open a symbol's definition. The viewer finds the location; deciding what
   * kind of tab it deserves (ordinary file inside the checkout, `external`
   * outside it) belongs to the window, which owns the tab strip.
   */
  onOpenLocation?: (location: { absolutePath: string; line: number; column: number }) => void;
  /**
   * Something on disk changed under the window (a rename applied across files,
   * a code action that created one). The window bumps its refresh token; the
   * viewer's own reload is already keyed on that token.
   */
  onFilesChanged?: () => void;
}) {
  const [state, setState] = useState<ViewerState>({ status: "loading" });
  /**
   * Absolute path on disk, once known. It is what turns the Monaco model into
   * something gopls can address: a `file://` URI instead of an `inmemory://`
   * one, so `textDocument/definition` has a document to answer about and a
   * definition can point back into this file.
   */
  const [absolutePath, setAbsolutePath] = useState<string | null>(external ? path : null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  /**
   * The model this viewer created, as opposed to one it borrowed.
   *
   * A `file://` URI is unique per file, so two tabs can end up pointing at the
   * same model (a file reached from the tree and from a search hit in another
   * repository section). Monaco allows that — one model, several views — but
   * only its creator may dispose it; disposing a borrowed model blanks the
   * other tab.
   */
  const ownedRef = useRef<monaco.editor.ITextModel | null>(null);
  const modelSeq = useRef(0);
  /**
   * The model on screen, mirrored into state. The symbol request has to re-run
   * when the model is *replaced* (another file, or a refresh that rebuilt it) —
   * a ref would not re-render anything.
   */
  const [activeModel, setActiveModel] = useState<monaco.editor.ITextModel | null>(null);
  /** Last position the pointer was over; see the hover effect below. */
  const pointerRef = useRef<monaco.Position | null>(null);
  /** 0-based caret line: drives the breadcrumb chain and the outline highlight. */
  const [caretLine, setCaretLine] = useState<number | null>(null);
  /**
   * The editor may only be created after the VS Code service graph is up; the
   * effects below are keyed on this flag so they run a second time once it is.
   */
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
  const previewPref = useExplorerViewPrefs((pref) => pref.markdownPreview);
  const setPreview = useExplorerViewPrefs((pref) => pref.setMarkdownPreview);
  const renderWhitespace = useExplorerViewPrefs((pref) => pref.renderWhitespace);
  const lineNumbers = useExplorerViewPrefs((pref) => pref.lineNumbers);
  const blameEnabled = useExplorerViewPrefs((pref) => pref.blame);
  /**
   * Bumped to open the breadcrumb symbol picker from outside the row: the
   * toolbar's outline button and `Ctrl+Shift+O`. VS Code has no persistent
   * outline rail — the outline *is* the breadcrumb dropdown there — so the old
   * rail preference is gone and this is the only symbol surface.
   */
  const [symbolPickerSeq, setSymbolPickerSeq] = useState(0);
  /** `Ctrl+G`: the line-number widget, which this editor kernel does not ship. */
  const [gotoOpen, setGotoOpen] = useState(false);

  const language = languageFor(path);
  const isMarkdown = language === "markdown";
  /**
   * Which renderer this tab uses. `code` and `markdown` are Monaco's; the other
   * seven kinds come from the attachment viewer's table (`file-kind.ts`), whose
   * media half never goes through `readFile` at all.
   */
  const surface = fileSurfaceFor(path);
  const media = isMediaSurface(surface);
  const text = state.status === "text" ? state.text : null;
  const hasText = text !== null;
  /**
   * Rendered form for the kinds that have one. Markdown keeps its persisted
   * preference (the reader's habit carries across files); table / tree / HTML
   * open on the rendered side, because recognising those kinds is the only
   * reason they are not just text.
   */
  const [stageOpen, setStageOpen] = useState(true);
  const richAvailable = hasSourceMode(surface);
  const richWanted = isMarkdown ? previewPref : stageOpen;
  const previewing = richAvailable && richWanted && hasText;
  const setRich = isMarkdown ? setPreview : setStageOpen;
  /** 1 at the reference font size; the preview scales its whole subtree by it. */
  const previewRatio = fontSize / DEFAULT_CODE_FONT_SIZE;

  // --- preview find -------------------------------------------------------

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  // Text search inside a rendered pane is a Markdown affordance; a table's own
  // column sort and a tree's collapse state are what those views need instead.
  const findable = previewing && isMarkdown;
  const matches = usePreviewMatches(previewRef, findable && findOpen, findQuery);
  const activeMatch = matches.length > 0 ? matches[Math.min(findIndex, matches.length - 1)] : undefined;
  useHighlightMatches(matches, activeMatch);

  // A new query restarts at the first hit rather than staying on a stale index.
  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  // Closing the preview must not leave the bar (or a registered highlight)
  // pointing at a pane that is no longer displayed.
  useEffect(() => {
    if (!previewing) setFindOpen(false);
  }, [previewing]);

  // Bring the active hit into view. `scrollIntoView` walks up to the nearest
  // scrollable ancestor, which is the preview pane, not the window.
  useEffect(() => {
    if (!activeMatch) return;
    const element =
      activeMatch.startContainer.parentElement ?? (activeMatch.startContainer as HTMLElement);
    element?.scrollIntoView({ block: "center" });
  }, [activeMatch]);

  /**
   * Pre-render the markdown while the reader is still looking at the source.
   *
   * Measured cause of the "opening the preview takes a moment" complaint: the
   * first render walks react-markdown over the whole document and every
   * `CodeBlock` inside it loads a Shiki grammar asynchronously, so the pane
   * appears empty and then fills in. Rendering one idle frame ahead of the
   * click makes the toggle a pure `display` change.
   */
  const [prerendered, setPrerendered] = useState(false);
  useEffect(() => {
    if (!isMarkdown || !hasText || previewing || prerendered) return;
    if ((text?.length ?? 0) > PRERENDER_MAX_CHARS) return;
    const idle = window.requestIdleCallback(() => setPrerendered(true), { timeout: 1_200 });
    return () => window.cancelIdleCallback(idle);
  }, [isMarkdown, hasText, previewing, prerendered, text]);

  const previewMounted = previewing || prerendered;

  useEffect(() => {
    let cancelled = false;
    // Media kinds are read as bytes by `FileStage`; `readFile` would refuse them
    // as binary and the tab would say "cannot preview" about a file it is about
    // to show perfectly well.
    if (media) return;
    // Silent refresh: a token bump (window focus, the refresh button) must not
    // blank a document that is already on screen. The editor keeps its model
    // until the new text arrives, and its scroll position survives the swap.
    setState((previous) => (previous.status === "text" ? previous : { status: "loading" }));

    // An external file is addressed by absolute path because that is all the
    // symbol jump knows; the main process decides whether it may be read.
    const request = external
      ? window.desktopAPI.explorer.readExternal(path)
      : window.desktopAPI.explorer.readFile(target, path, { repoId });

    // The model needs a `file://` URI for gopls to address it, and the renderer
    // cannot build one from a relative path. An external file already is one.
    const absoluteRequest = external
      ? Promise.resolve({ ok: true as const, absolutePath: path })
      : window.desktopAPI.explorer.absolutePath(target, path, { repoId });
    void absoluteRequest.then((result) => {
      if (cancelled) return;
      setAbsolutePath(result.ok ? result.absolutePath : null);
    });

    void request.then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        const message =
          result.reason === "outside-root"
            ? strings.outsideRoot
            : result.reason === "denied"
              ? strings.externalDenied
              : strings.loadFailed;
        setState({ status: "error", message });
        return;
      }
      // The two channels answer with different envelopes (the external one also
      // carries the file's provenance); the content inside is the same shape.
      const content = "file" in result ? result.file.content : result.content;
      if (content.kind === "text") {
        setState({ status: "text", text: content.text });
        return;
      }
      setState({
        status: "note",
        message: content.kind === "binary" ? strings.binary : strings.tooLarge,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [target, repoId, path, external, refreshToken, strings, media]);

  useMonacoTheme();
  useCtrlWheelZoom(hostRef, zoomCode, hasText && !previewing);
  useCtrlWheelZoom(previewRef, zoomCode, previewing);

  // --- editor lifecycle ----------------------------------------------------

  // Created once, when the first document arrives, and kept across refreshes and
  // across a switch to the preview: re-creating it would throw away the scroll
  // position, the find widget and the undo stack on every toggle.
  useEffect(() => {
    const host = hostRef.current;
    if (!monacoReady || !hasText || !host) return;

    const editor = monaco.editor.create(host, {
      ...BASE_EDITOR_OPTIONS,
      theme: currentThemeName(),
      value: "",
      language: "plaintext",
    });
    editorRef.current = editor;

    return () => {
      editor.dispose();
      editorRef.current = null;
      // Only what this viewer created may be released; a model borrowed from
      // another tab has to outlive it.
      ownedRef.current?.dispose();
      ownedRef.current = null;
      modelRef.current = null;
      setActiveModel(null);
    };
  }, [hasText, monacoReady]);

  // The document on screen, re-read into the model it already has.
  //
  // This used to call `createModel` on every refresh. Monaco refuses a second
  // model for the same URI ("Cannot add model because it already exists"), so
  // every focus-regain re-read threw — and the throw happened *after* the new
  // text had been read, which is why the failure only showed up as a stale
  // document plus a console error. Refreshing is also not "open another file":
  // the reader keeps their scroll position, their find query and any folded
  // ranges, which an edit in place preserves and a new model does not.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || text === null) return;

    const seq = (modelSeq.current += 1);
    // A real URI when the absolute path is known, so the model is addressable
    // by the language server. The `inmemory:` fallback keeps a file readable
    // when the absolute-path channel refused (a path deleted since the tab was
    // opened) instead of blanking the document.
    const uri = absolutePath
      ? monaco.Uri.file(absolutePath)
      : monaco.Uri.parse(`inmemory://v/${seq}/${encodeURIComponent(baseName(path))}`);
    const current = modelRef.current;
    const sameDocument = current !== null && current.uri.toString() === uri.toString();
    // Another tab's model for the same file: share it rather than throwing.
    const borrowed = sameDocument ? null : monaco.editor.getModel(uri);

    let model: monaco.editor.ITextModel;
    if (sameDocument) {
      model = current;
    } else if (borrowed) {
      model = borrowed;
    } else {
      model = monaco.editor.createModel(text, language, uri);
    }
    // `applyEdits`, not `setValue`: the latter resets the scroll position and
    // the undo stack, which is exactly the state a silent refresh must keep.
    if (model.getValue() !== text) {
      model.applyEdits([{ range: model.getFullModelRange(), text }]);
    }

    const scrollTop = editor.getScrollTop();
    if (!sameDocument) editor.setModel(model);
    modelRef.current = model;
    if (!sameDocument) ownedRef.current = borrowed ? null : model;
    // Leaving the model this viewer created: now nobody owns it but us.
    if (current && current !== model && ownedRef.current !== current) current.dispose();
    if (current && current !== model) editor.setScrollTop(scrollTop);
    setActiveModel(model);
    setCaretLine((editor.getPosition()?.lineNumber ?? 1) - 1);
  }, [text, language, path, monacoReady, absolutePath]);

  // --- inline blame --------------------------------------------------------

  /**
   * One `git blame` per file, only while the annotation is switched on.
   *
   * Cached for the lifetime of the tab: the annotation is about history, which
   * does not change when the window regains focus or the reader hits refresh.
   * Switching the annotation off clears it, so turning it back on asks again —
   * that is the reader saying "show me what is true now".
   *
   * `external` files (standard library, modules) are skipped: they are not in
   * this repository, so there is no blame to read, and asking would produce a
   * failure the toolbar would have to explain on every symbol jump.
   */
  const [blame, setBlame] = useState<
    { status: "idle" } | { status: "ready"; lines: ExplorerBlameLine[]; truncated: boolean } | { status: "failed" }
  >({ status: "idle" });

  useEffect(() => {
    if (!blameEnabled || external || !hasText) {
      setBlame({ status: "idle" });
      return;
    }
    let alive = true;
    void window.desktopAPI.explorer.blame(target, path, { repoId }).then((result) => {
      if (!alive) return;
      setBlame(
        result.ok
          ? { status: "ready", lines: result.lines, truncated: result.truncated }
          : { status: "failed" },
      );
    });
    return () => {
      alive = false;
    };
  }, [blameEnabled, external, hasText, target, path, repoId]);

  /**
   * Paint the annotations.
   *
   * One `after` decoration per line. Grouping consecutive lines by commit would
   * halve the decoration count on an untouched file, but it would also annotate
   * only the *last* line of each run — i.e. leave most lines looking like nobody
   * wrote them, which is the opposite of what the reader switched on. Monaco
   * handles thousands of inline decorations; the ceiling that matters is on the
   * data (`BLAME_MAX_LINES`), not on the rendering.
   */
  const localeForBlame = useLocale();
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !monacoReady) return;
    const model = editor.getModel();
    if (!model) return;
    const collection = editor.createDecorationsCollection([]);
    if (blame.status !== "ready") {
      return () => {
        collection.clear();
      };
    }
    const lines = linesWithin(blame.lines, model.getLineCount());
    collection.set(
      lines.map((line) => ({
        range: new monaco.Range(line.line, 1, line.line, 1),
        options: {
          // `after` puts the text at the end of the line's own content, which is
          // what makes it read as an annotation rather than as code.
          after: {
            content: `  ${formatBlameLine(line, localeForBlame)}`,
            inlineClassName: "explorer-inline-blame",
          },
          hoverMessage: { value: blameHover(line, localeForBlame) },
          // Never the reader's own text: a copy of the line must not carry the
          // annotation into their clipboard.
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      })),
    );
    return () => {
      collection.clear();
    };
  }, [blame, monacoReady, activeModel, localeForBlame]);

  // The caret is the breadcrumb's only input: it decides which enclosing
  // symbols are on the trail. Re-subscribed per model so a stale editor cannot
  // report a position from a document nobody is looking at.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !monacoReady) return;
    const subscription = editor.onDidChangeCursorPosition((event) =>
      setCaretLine(event.position.lineNumber - 1),
    );
    return () => subscription.dispose();
  }, [monacoReady, activeModel]);

  /**
   * Jump to a search hit.
   *
   * Keyed by path + position so a silent refresh (window focus, manual
   * refresh) does not yank the reader back to the hit they already navigated
   * away from — and so clicking a second hit in the same file does move.
   */
  const revealedKey = useRef<string | null>(null);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || text === null || revealLine === null || revealLine <= 0) return;
    const key = `${path}\u0000${revealLine}\u0000${revealColumn ?? 1}`;
    if (revealedKey.current === key) return;
    revealedKey.current = key;
    const lineCount = editor.getModel()?.getLineCount() ?? revealLine;
    const line = Math.min(revealLine, lineCount);
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: Math.max(1, revealColumn ?? 1) });
    editor.focus();
  }, [text, path, revealLine, revealColumn, monacoReady]);

  // --- language server -----------------------------------------------------

  /**
   * `idle` until a Go file in the checkout asks for a server; `unavailable`
   * means this machine has no gopls, or the directory has no module. The tab
   * still reads perfectly well in both cases — a language service is an
   * addition, never a precondition.
   */
  const [lspState, setLspState] = useState<"idle" | "connecting" | "ready" | "unavailable">("idle");
  /** Why it is unavailable, so the breadcrumb row can say it instead of nothing. */
  const [lspReason, setLspReason] = useState<LspFailureReason | null>(null);
  /**
   * The server's own words when the failure was not one of the two the UI has a
   * dedicated message for. "符号服务出错" alone left the reader (and the person
   * they reported it to) with nothing to act on: a crashed server, a timed-out
   * handshake and a bad module graph all read identically.
   */
  const [lspDetail, setLspDetail] = useState<string | null>(null);
  /**
   * The live connection, held in state rather than read from the module-level
   * `activeConnection()`: the symbol request and the F12 action both have to
   * re-run when a server arrives, and a module variable triggers no render.
   */
  const [connection, setConnection] = useState<LspConnection | null>(null);
  /**
   * Standard-library and module files are outside every workspace view. gopls
   * would treat them as orphan documents, so they are read, highlighted and
   * jumped *to* but never synchronised.
   */
  const servicesGo = language === "go" && !external;

  useEffect(() => {
    // The server's root comes from the file's own path: a task worktree is a
    // container and the `go.work` lives in the checkout inside it, so attaching
    // on the window root indexes nothing. Wait for the absolute path, which is
    // what the main process uses to find the module.
    if (!monacoReady || !servicesGo || !absolutePath) return;
    let alive = true;
    /** The claim this effect holds, released on cleanup or on a late arrival. */
    let held: LspConnection | null = null;
    setLspState((previous) => (previous === "ready" ? previous : "connecting"));
    void connectLanguageServer(target, repoId, absolutePath).then((result) => {
      if (!alive) {
        // Resolved after the tab moved on: hand the claim straight back so the
        // pooled client is not kept alive by a viewer nobody sees.
        if (result.state === "ready") releaseLanguageServer(result.connection);
        return;
      }
      if (result.state === "ready") {
        held = result.connection;
        setConnection(result.connection);
        setLspReason(null);
        setLspDetail(null);
        setLspState("ready");
        return;
      }
      setConnection(null);
      setLspReason(result.reason);
      setLspDetail(result.message ?? null);
      setLspState("unavailable");
    });
    return () => {
      alive = false;
      releaseLanguageServer(held);
      setConnection(null);
    };
  }, [monacoReady, servicesGo, target, repoId, absolutePath]);

  const outline = useDocumentSymbols(connection, activeModel, servicesGo && lspState === "ready");
  /**
   * A refresh now edits the model in place (see above), so the model identity
   * no longer changes and `useDocumentSymbols` would keep the tree of the
   * previous text. Re-asking on a content change restores what a model swap
   * used to do for free.
   */
  const lastOutlineText = useRef<string | null>(null);
  const reloadSymbols = outline.reload;
  useEffect(() => {
    if (text === null) return;
    const changed = lastOutlineText.current !== null && lastOutlineText.current !== text;
    lastOutlineText.current = text;
    if (changed) reloadSymbols();
  }, [text, reloadSymbols]);
  /**
   * Nothing from the server: scan the text instead.
   *
   * gopls only speaks Go, and most of this repo is TypeScript — without a
   * fallback, every `.ts` tab would have an empty outline and the feature would
   * look absent rather than partial. The scan is honest about being a scan (the
   * panel says so); as soon as a server answers, its tree wins.
   */
  const scanned = useMemo(
    () => outlineFromText(language, text ?? ""),
    [language, text],
  );
  const symbols = outline.state.symbols.length > 0 ? outline.state.symbols : scanned;
  /**
   * Where the tree came from. A text scan is not a language server, and the row
   * says so rather than letting the reader assume it is exact.
   */
  const scanHint = outline.state.symbols.length === 0 && symbols.length > 0 ? strings.outlineHeuristic : null;
  /**
   * Caret → enclosing symbols. Only the chain matters to the breadcrumbs; the
   * outline uses the same tree to highlight the row being read.
   */
  const chain = caretLine === null ? [] : symbolChainAt(symbols, caretLine);

  /**
   * Symbol navigation: one place that turns "the caret is here" into a request
   * and an answer.
   *
   * The requests go through the client rather than a Monaco provider: a provider
   * would have to open the result itself, and opening a tab is the window's
   * decision, not the editor's. Every method returns LSP `Location`s, which all
   * three of VS Code's navigation commands share — only the method name differs
   * (`definition`, `typeDefinition`, `implementation`, `references`).
   */
  const locationsFor = useCallback(
    async (
      method: "textDocument/definition" | "textDocument/typeDefinition" | "textDocument/implementation" | "textDocument/references",
      position: monaco.Position,
    ): Promise<ReferenceItem[]> => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || !model || !connection) return [];
      const params: Record<string, unknown> = {
        textDocument: { uri: model.uri.toString() },
        position: { line: position.lineNumber - 1, character: position.column - 1 },
      };
      if (method === "textDocument/references") params.context = { includeDeclaration: true };
      try {
        const answer = await connection.client.sendRequest<unknown>(method, params);
        return allLocations(answer);
      } catch {
        // Server gone or request cancelled: the document is still readable.
        return [];
      }
    },
    [connection],
  );

  /** Menu commands: the pointer's token first, the caret as a fallback. */
  const positionForMenu = useCallback(
    () => pointerRef.current ?? editorRef.current?.getPosition() ?? null,
    [],
  );

  const jumpTo = useCallback(
    async (method: Parameters<typeof locationsFor>[0]) => {
      const position = positionForMenu();
      if (!position) return;
      const [first] = await locationsFor(method, position);
      if (first) onOpenLocation?.(first);
    },
    [locationsFor, onOpenLocation, positionForMenu],
  );

  const [references, setReferences] = useState<{
    status: "idle" | "loading" | "ready";
    items: ReferenceItem[];
  }>({ status: "idle", items: [] });

  // --- G-21: rename symbol and code actions -------------------------------
  //
  // Both are write operations, and both are driven from the editor rather than
  // from a provider: a Monaco `RenameProvider` would apply the edit to a
  // read-only model, which loses it on the next reload. Instead the request goes
  // out through the client, the answer is applied to the files on disk, and the
  // window refreshes. One consequence worth stating: this window has no unsaved
  // state, so there is nothing to merge with — what is on disk is what gets
  // edited.

  /** The rename dialog: the caret position it was opened at, and the old name. */
  const [renamePrompt, setRenamePrompt] = useState<{
    position: monaco.Position;
    initialValue: string;
  } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [actions, setActions] = useState<{
    status: "idle" | "loading" | "ready";
    position: monaco.Position | null;
    items: Array<{ title: string; edit: LspWorkspaceEdit | null; unsupported: boolean }>;
  }>({ status: "idle", position: null, items: [] });

  /**
   * Write one `WorkspaceEdit` to disk.
   *
   * Returns the message to show, or null on success. Files outside the root are
   * skipped rather than refused wholesale: gopls happily offers a rename that
   * touches a module in the cache, and the useful half of that answer is still
   * the part inside the task.
   */
  const applyWorkspaceEdit = useCallback(
    async (edit: LspWorkspaceEdit): Promise<string | null> => {
      const rootUri = connection?.rootUri.toString() ?? "";
      const outcome = await applyWorkspaceEditToDisk(
        edit,
        {
          read: async (path) => {
            const read = await window.desktopAPI.explorer.readFile(target, path, { repoId });
            return read.ok && read.content.kind === "text" ? read.content.text : null;
          },
          write: async (path, text) => {
            const saved = await window.desktopAPI.explorer.writeFile(target, path, text, { repoId });
            return saved.ok ? { ok: true } : { ok: false, reason: saved.reason };
          },
        },
        rootUri,
      );

      if (outcome.kind === "nothing") {
        return outcome.unsupported.length > 0 ? strings.applyEditFailed : strings.codeActionEmpty;
      }
      if (outcome.kind === "failed") {
        // Say which file and why: a rename that stopped halfway is the one
        // failure where "it did not work" is not enough to act on.
        return writeFailureText(strings, outcome.reason, `${strings.applyEditFailed} (${outcome.path})`);
      }
      onFilesChanged?.();
      // A partial answer is still an answer; say what could not be done rather
      // than reporting success for a rename that skipped a file.
      return outcome.outside.length > 0 || outcome.unsupported.length > 0
        ? strings.applyEditFailed
        : null;
    },
    [connection, onFilesChanged, repoId, strings, target],
  );

  /**
   * `F2`. `prepareRename` first, because that is what tells the server to say
   * "this is not a renameable symbol" instead of answering with an edit that
   * renames nothing — and because the placeholder it returns is the right text
   * to pre-fill the dialog with.
   */
  const startRename = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const position = editor?.getPosition();
    if (!editor || !model || !position || !connection) return;

    const params = {
      textDocument: { uri: model.uri.toString() },
      position: { line: position.lineNumber - 1, character: position.column - 1 },
    };
    try {
      const prepared = await connection.client.sendRequest<unknown>(
        "textDocument/prepareRename",
        params,
      );
      const initialValue =
        typeof prepared === "string"
          ? prepared
          : (prepared as { placeholder?: unknown } | null)?.placeholder;
      setRenameError(null);
      setRenamePrompt({
        position,
        initialValue:
          typeof initialValue === "string" && initialValue.length > 0
            ? initialValue
            : (model.getWordAtPosition(position)?.word ?? ""),
      });
    } catch {
      // The server refused: the caret is not on a symbol it can rename. Saying
      // so is better than opening a dialog that will fail after typing.
      setRenameError(strings.renameFailed);
    }
  }, [connection, strings.renameFailed]);

  const submitRename = useCallback(
    async (newName: string) => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!model || !renamePrompt || !connection) return;
      const params = {
        textDocument: { uri: model.uri.toString() },
        position: {
          line: renamePrompt.position.lineNumber - 1,
          character: renamePrompt.position.column - 1,
        },
        newName,
      };
      try {
        const edit = await connection.client.sendRequest<LspWorkspaceEdit>(
          "textDocument/rename",
          params,
        );
        const failure = await applyWorkspaceEdit(edit);
        if (failure) {
          setRenameError(failure);
          return;
        }
        setRenamePrompt(null);
        setRenameError(null);
      } catch {
        setRenameError(strings.renameFailed);
      }
    },
    [applyWorkspaceEdit, connection, renamePrompt, strings.renameFailed],
  );

  /**
   * `Ctrl+.` — ask the server what it can do at the caret.
   *
   * The cursor position is captured with the answer so that picking an item
   * applies *that* item's edit; re-reading the caret after the list has been on
   * screen would let a stray click move the target.
   */
  const openCodeActions = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const position = editor?.getPosition();
    if (!editor || !model || !position || !connection) return;

    const params = {
      textDocument: { uri: model.uri.toString() },
      range: {
        start: { line: position.lineNumber - 1, character: position.column - 1 },
        end: { line: position.lineNumber - 1, character: position.column - 1 },
      },
      context: { diagnostics: [] },
    };
    setActions({ status: "loading", position, items: [] });
    try {
      const answer = await connection.client.sendRequest<unknown>("textDocument/codeAction", params);
      const raw = Array.isArray(answer) ? answer : [];
      const items = raw.flatMap((candidate) => {
        if (typeof candidate !== "object" || candidate === null) return [];
        const record = candidate as { title?: unknown; edit?: unknown; command?: unknown; disabled?: unknown };
        if (typeof record.title !== "string") return [];
        // A disabled action is real information (gopls uses it to explain why
        // an import cannot be added), so it stays in the list, greyed out.
        return [
          {
            title: record.title,
            edit: (record.edit ?? null) as LspWorkspaceEdit | null,
            unsupported: record.edit == null,
          },
        ];
      });
      setActions({ status: "ready", position, items });
    } catch {
      setActions({ status: "ready", position, items: [] });
    }
  }, [connection]);

  const pickAction = useCallback(
    async (index: number) => {
      const item = actions.items[index];
      setActions({ status: "idle", position: null, items: [] });
      if (!item?.edit) {
        window.alert(strings.codeActionEmpty);
        return;
      }
      const failure = await applyWorkspaceEdit(item.edit);
      if (failure) window.alert(failure);
    },
    [actions.items, applyWorkspaceEdit, strings.codeActionEmpty],
  );

  const findReferences = useCallback(async () => {
    const position = positionForMenu();
    if (!position) return;
    setReferences({ status: "loading", items: [] });
    const items = await locationsFor("textDocument/references", position);
    setReferences({ status: "ready", items });
  }, [locationsFor, positionForMenu]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !connection) return;

    const action = editor.addAction({
      id: "explorer.goToDefinition",
      label: strings.goToDefinition,
      keybindings: [monaco.KeyCode.F12],
      // VS Code files "Go to Definition" under the navigation group of the
      // right-click menu; without a group it only exists in the command palette.
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1.5,
      run: (instance) => {
        const position = instance.getPosition();
        if (position) void locationsFor("textDocument/definition", position).then(([first]) => {
          if (first) onOpenLocation?.(first);
        });
      },
    });
    const click = editor.onMouseDown((event) => {
      // Ctrl on Windows/Linux, Cmd on macOS — the same chord as VS Code.
      if (!event.event.ctrlKey && !event.event.metaKey) return;
      const position = event.target.position;
      if (!position) return;
      event.event.preventDefault();
      void locationsFor("textDocument/definition", position).then(([first]) => {
        if (first) onOpenLocation?.(first);
      });
    });
    return () => {
      action.dispose();
      click.dispose();
    };
  }, [connection, onOpenLocation, locationsFor, strings.goToDefinition]);

  /**
   * `F2` and `Ctrl+.`, the two write-shaped keys VS Code binds in the editor.
   *
   * Registered apart from the navigation action above because they nap on
   * different state: those two only need a connection, these also need the
   * handlers that write.
   */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !connection) return;

    const rename = editor.addAction({
      id: "explorer.renameSymbol",
      label: strings.renameSymbol,
      keybindings: [monaco.KeyCode.F2],
      contextMenuGroupId: "modification",
      contextMenuOrder: 1,
      run: () => void startRename(),
    });
    const codeAction = editor.addAction({
      id: "explorer.codeAction",
      label: strings.codeActions,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Period],
      contextMenuGroupId: "modification",
      contextMenuOrder: 2,
      run: () => void openCodeActions(),
    });
    return () => {
      rename.dispose();
      codeAction.dispose();
    };
  }, [connection, openCodeActions, startRename, strings.codeActions, strings.renameSymbol]);

  /**
   * Ctrl/Cmd + hover: underline the symbol and switch to a pointer.
   *
   * VS Code only underlines something that is actually navigable, so the hover
   * asks the server for a definition before decorating — debounced, and cached
   * per word, because `mousemove` fires many times a second over one token.
   */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !connection) return;

    const decorations = editor.createDecorationsCollection([]);
    const cache = new Map<string, boolean>();
    let ctrlHeld = false;
    let hovered: { position: monaco.Position; word: monaco.editor.IWordAtPosition } | null = null;
    let timer: number | null = null;

    const clear = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      decorations.clear();
    };

    const decorate = async () => {
      if (!ctrlHeld || !hovered) return;
      const { position, word } = hovered;
      const model = editor.getModel();
      if (!model) return;
      const key = `${model.uri.toString()}:${word.word}`;
      let navigable = cache.get(key);
      if (navigable === undefined) {
        const found = await locationsFor("textDocument/definition", position);
        navigable = found.length > 0;
        cache.set(key, navigable);
      }
      if (!navigable || !ctrlHeld) return;
      // Re-read the word: the pointer may have moved to another token while the
      // request was in flight.
      const still = hovered;
      if (!still || still.word.word !== word.word) return;
      decorations.set([
        {
          range: new monaco.Range(
            still.position.lineNumber,
            still.word.startColumn,
            still.position.lineNumber,
            still.word.endColumn,
          ),
          options: { inlineClassName: "explorer-definition-link" },
        },
      ]);
    };

    const move = editor.onMouseMove((event) => {
      const position = event.target.position;
      // Remembered for the context menu: a right-click does not move Monaco's
      // caret when its own menu is off, so "go to definition" from the menu has
      // to use the token under the pointer, exactly like the F12 key uses the
      // caret.
      pointerRef.current = position ?? null;
      if (!ctrlHeld) return;
      if (!position) {
        clear();
        hovered = null;
        return;
      }
      const word = editor.getModel()?.getWordAtPosition(position) ?? null;
      if (!word) {
        clear();
        hovered = null;
        return;
      }
      hovered = { position, word };
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void decorate(), 120);
    });

    const leave = editor.onMouseLeave(() => {
      hovered = null;
      clear();
    });

    // `mousemove` carries the modifier state, so the editor only learns about a
    // change of modifier on the next movement — these listeners make the
    // underline appear and disappear under a stationary pointer too.
    const onKey = (event: KeyboardEvent) => {
      const held = event.ctrlKey || event.metaKey;
      if (held === ctrlHeld) return;
      ctrlHeld = held;
      if (!held) {
        hovered = null;
        clear();
      }
    };

    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onKey as unknown as EventListener);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onKey as unknown as EventListener);
      clear();
      move.dispose();
      leave.dispose();
      decorations.clear();
    };
  }, [connection, locationsFor]);

  /**
   * Folding keybindings, the four VS Code chords.
   *
   * Monaco's standalone build ships the folding *commands* but none of VS
   * Code's *keybindings* — those live in VS Code's keybinding service, which is
   * not part of the editor API. `addCommand` binds them without adding rows to
   * any menu, which is what VS Code does too: folding is keyboard-only there.
   */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !monacoReady) return;
    const chords: Array<[number, string]> = [
      [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.BracketLeft, "editor.fold"],
      [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.BracketRight, "editor.unfold"],
      [
        monaco.KeyMod.chord(
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK,
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.Digit0,
        ),
        "editor.foldAll",
      ],
      [
        monaco.KeyMod.chord(
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK,
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyJ,
        ),
        "editor.unfoldAll",
      ],
    ];
    for (const [keys, command] of chords) {
      editor.addCommand(keys, () => {
        void editor.getAction(command)?.run();
      });
    }
  }, [monacoReady]);

  // Options are pushed, never re-created: `updateOptions` keeps the scroll
  // position and the find widget alive. This also covers the case where the
  // editor was created after the preference was already changed.
  useEffect(() => {
    editorRef.current?.updateOptions({
      fontSize,
      wordWrap: wordWrap ? "on" : "off",
      // `renderWhitespace` and `lineNumbers` are the two VS Code "View" menu
      // states this window was missing entirely.
      renderWhitespace,
      lineNumbers,
    });
  }, [fontSize, wordWrap, renderWhitespace, lineNumbers, hasText]);

  // Inlay hints are drawn only when asked for. gopls serves them; before this
  // the option was pinned off, so `:=` showed no inferred types anywhere.
  useEffect(() => {
    editorRef.current?.updateOptions(lspEditorOptions(connection !== null));
  }, [connection, hasText]);

  // Monaco measures its container; while the preview is showing the host is
  // `display: none` and measures zero, so it has to be re-laid out on return.
  useEffect(() => {
    if (!previewing) editorRef.current?.layout();
  }, [previewing]);

  // Same reason, one level up: the whole tab is `display: none` while another
  // tab is active, so the editor comes back at 0 × 0 without this.
  useEffect(() => {
    if (visible) editorRef.current?.layout();
  }, [visible]);

  // The outline used to take width away from the editor; the picker does not,
  // so the only re-layout triggers left are the preview and tab visibility.
  useEffect(() => {
    if (visible && !previewing) editorRef.current?.layout();
  }, [visible, previewing]);

  // VS Code's `Ctrl+Shift+O` ("Go to symbol in editor"): the same dropdown the
  // breadcrumb row opens.
  //
  // `visible` is part of the contract, not a detail: every open tab stays
  // mounted and only toggles `hidden`, so without it one keystroke opens one
  // picker per open tab — five tabs, five overlays.
  useEffect(() => {
    if (!visible || !hasText || previewing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "o") return;
      event.preventDefault();
      setSymbolPickerSeq((value) => value + 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, hasText, previewing]);

  // VS Code's `Ctrl+G`. The chord is claimed by the workbench's quick-access
  // service, which this window never loads (see `monaco-setup.ts`: only the
  // base and host overrides are installed), so the widget is drawn here.
  useEffect(() => {
    if (!visible || !hasText || previewing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "g") return;
      event.preventDefault();
      setGotoOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, hasText, previewing]);

  // A tab switch or a flip to the preview must not leave the widget floating
  // over a surface that is no longer the editor.
  useEffect(() => {
    if (previewing) setGotoOpen(false);
  }, [previewing]);

  // VS Code's "open preview to the side"; here it flips the same pane.
  useEffect(() => {
    if (!visible || !isMarkdown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "v") return;
      event.preventDefault();
      setPreview(!useExplorerViewPrefs.getState().markdownPreview);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, isMarkdown, setPreview]);

  /**
   * `Ctrl+F` over the preview.
   *
   * Only intercepted while the preview is the visible surface — in the source
   * view the key still belongs to Monaco's own find widget, and in a background
   * tab it belongs to nobody.
   */
  useEffect(() => {
    if (!visible || !previewing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFindOpen(true);
        return;
      }
      if (event.key === "Escape" && findOpen) {
        event.preventDefault();
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, previewing, findOpen]);

  /** Absolute on disk: an external tab already holds it, an in-tree one asks. */
  const copyAbsolutePath = useCallback(async () => {    if (external) {
      await writeClipboard(path);
      return;
    }
    const result = await window.desktopAPI.explorer.absolutePath(target, path, { repoId });
    if (result.ok) await writeClipboard(result.absolutePath);
  }, [external, path, target, repoId]);

  const copyRelativePath = useCallback(async () => {
    if (external) return;
    await writeClipboard(path);
  }, [external, path]);

  const showInFolder = useCallback(async () => {
    if (external) return;
    await window.desktopAPI.explorer.showInFolder(target, path, { repoId });
  }, [external, path, target, repoId]);

  /** Monaco's own clipboard commands, for the menu entries VS Code has. */
  const runEditorAction = useCallback((id: string) => {
    void editorRef.current?.getAction(id)?.run();
  }, []);

  /** The rendered pane has no editor behind it; its selection is the DOM's. */
  const copyPreviewSelection = useCallback(async () => {
    const selected = window.getSelection()?.toString() ?? "";
    if (selected) await writeClipboard(selected);
  }, []);

  /** Move the caret to a symbol's declaration, in this file. */
  const revealAt = useCallback((line: number, column: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.revealLineInCenter(line + 1);
    editor.setPosition({ lineNumber: line + 1, column: column + 1 });
    editor.focus();
  }, []);

  // --- render --------------------------------------------------------------

  const previewToggle =
    richAvailable && hasText ? { previewing, onChange: setRich } : undefined;

  /**
   * Why the symbol features are missing, in one word at the end of the trail.
   * Silence here is what made the last round unreadable: an empty outline and a
   * dead F12 look identical whether gopls is absent, the module was not found,
   * or the server crashed.
   */
  const lspHint =
    servicesGo && lspState === "unavailable"
      ? lspReason === "no-module"
        ? strings.noGoModule
        : lspReason === "no-server"
          ? strings.noGoServer
          : strings.symbolServiceFailed
      : null;

  /** LSP unavailability first, then "this is only a text scan". */
  const breadcrumbHint = lspHint
    ? lspDetail
      ? `${lspHint}（${lspDetail.length > 120 ? `${lspDetail.slice(0, 120)}…` : lspDetail}）`
      : lspHint
    : scanHint;

  // Images, PDFs and media own their whole tab: no source to show, and Monaco's
  // toolbar (font size, wrap) means nothing to them.
  if (media) {
    return <FileStage target={target} repoId={repoId} path={path} surface={surface} text={null} strings={strings} />;
  }

  if (state.status === "loading" || state.status === "note" || state.status === "error") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <CodeToolbar strings={strings} />
        <div className="flex flex-1 items-center justify-center p-6 text-center text-body text-muted-foreground">
          {state.status === "loading" ? strings.loading : state.message}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <CodeToolbar
        strings={strings}
        previewToggle={previewToggle}
        // Source view only: while the rendered pane is showing, neither switch
        // has anything to act on.
        textViewToggles={hasText && !previewing}
        outlineToggle={
          hasText && !previewing ? { onOpen: () => setSymbolPickerSeq((value) => value + 1) } : undefined
        }
        // Hidden for an external file (nothing to blame) and for the rendered
        // pane; `available: false` is git refusing, which the tooltip explains.
        blameToggle={
          hasText && !previewing && !external
            ? { on: blameEnabled, available: blame.status !== "failed" }
            : undefined
        }
      />
      {!previewing && (
        <Breadcrumbs
          path={path}
          chain={chain}
          activeLine={caretLine}
          symbols={symbols}
          onReveal={revealAt}
          strings={strings}
          hint={breadcrumbHint}
          openSignal={symbolPickerSeq}
        />
      )}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ContextMenu>
            <ContextMenuTrigger className="relative min-h-0 flex-1" render={<div />}>
          {gotoOpen && (
            <GotoLineBar
              strings={strings}
              lineCount={activeModel?.getLineCount() ?? 1}
              onGo={(target) => {
                setGotoOpen(false);
                // `revealAt` is 0-based, the widget is 1-based: the reader types
                // the number they see in the gutter.
                revealAt(target.line - 1, target.column - 1);
              }}
              onClose={() => setGotoOpen(false)}
            />
          )}
          {/* Kept mounted while previewing so the editor survives the toggle. */}
          <div
            ref={hostRef}
            className={previewing ? "hidden" : "h-full w-full"}
            data-file-host="monaco"
          />
          {isMarkdown && previewMounted && (
            <div
              ref={previewRef}
              // Pre-rendered but not selected: mounted, not displayed, so the
              // toggle is instant. `hidden` still lets React and Shiki finish
              // their work, and costs no layout.
              className={previewing ? "h-full overflow-auto [scrollbar-gutter:stable]" : "hidden"}
              data-file-host="markdown"
            >
              {/*
               * Zooming goes through `zoom`, not through `--content-size`.
               * Measured: the app's `text-*` tokens are resolved where they are
               * *declared* (`:root`), so `--text-body` already computes to
               * `calc(14px * 1)` there and redefining `--content-size` on a
               * descendant changes nothing inside it. A font-size on this
               * wrapper is no better — it would scale only the elements that
               * inherit it, leaving every heading, table and code block fixed.
               *
               * Two consequences of `zoom` that the sizing has to absorb:
               *
               * - It scales the element's box too, so `width: 100%` at 125%
               *   renders 125% of the pane and forces a horizontal scrollbar.
               *   Dividing the width by the ratio keeps the *rendered* width
               *   equal to the pane's — the preview reflows instead of
               *   scrolling sideways, and the text still gets bigger.
               * - Padding is scaled as well, so it is divided by the same ratio
               *   to keep the visual gutter constant.
               *
               * There is deliberately no max-width: a fixed measure left large
               * empty bands on both sides in a wide window (measured 880 px of
               * content inside a ~1 100 px pane at 125%). VS Code's preview
               * fills the pane, and so does this one.
               */}
              <article
                className="mx-auto w-full"
                style={{
                  zoom: previewRatio,
                  width: `calc(100% / ${previewRatio})`,
                  paddingLeft: PREVIEW_GUTTER_PX / previewRatio,
                  paddingRight: PREVIEW_GUTTER_PX / previewRatio,
                  paddingTop: PREVIEW_GUTTER_PX / previewRatio,
                  paddingBottom: PREVIEW_GUTTER_PX / previewRatio,
                }}
              >
                <Markdown mode="full">{state.text}</Markdown>
              </article>
            </div>
          )}
          {previewing && !isMarkdown && (
            // Table / tree / HTML. Mounted only while selected: unlike the
            // Markdown pane there is nothing to warm up, and a table of 20 k rows
            // should not be built behind a source view nobody toggled.
            <div className="h-full min-h-0" data-file-host="stage">
              <FileStage
                target={target}
                repoId={repoId}
                path={path}
                surface={surface}
                text={state.text}
                strings={strings}
              />
            </div>
          )}
          {previewing && findOpen && (
            <PreviewFindBar
              strings={strings}
              query={findQuery}
              onChange={setFindQuery}
              total={matches.length}
              index={Math.min(findIndex, Math.max(0, matches.length - 1))}
              onPrev={() =>
                setFindIndex((current) =>
                  matches.length === 0 ? 0 : (current - 1 + matches.length) % matches.length,
                )
              }
              onNext={() =>
                setFindIndex((current) => (matches.length === 0 ? 0 : (current + 1) % matches.length))
              }
              onClose={() => setFindOpen(false)}
            />
          )}
        </ContextMenuTrigger>

        <ContextMenuContent>
          {connection && (
            <>
              {/* VS Code's navigation group. "Peek" has no surface here yet, so
                  it is left out rather than shown as a dead row. */}
              <ContextMenuItem onClick={() => void jumpTo("textDocument/definition")}>
                <CornerDownRight />
                {strings.goToDefinition}
                <ContextMenuShortcut>F12</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onClick={() => void jumpTo("textDocument/typeDefinition")}>
                <Type />
                {strings.goToTypeDefinition}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => void jumpTo("textDocument/implementation")}>
                <Component />
                {strings.goToImplementation}
                {/* eslint-disable-next-line no-restricted-syntax -- keyboard shortcut, not prose */}
                <ContextMenuShortcut>Ctrl+F12</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onClick={() => void findReferences()}>
                <Search />
                {strings.goToReferences}
                {/* eslint-disable-next-line no-restricted-syntax -- keyboard shortcut, not prose */}
                <ContextMenuShortcut>Shift+F12</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          {richAvailable && (
            <>
              <ContextMenuItem onClick={() => setRich(!richWanted)}>
                {previewing ? <Code /> : <Eye />}
                {previewing ? strings.viewSource : strings.viewPreview}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          {/* Monaco's own menu is switched off (`contextmenu: false`) so the
              window can draw this one; clipboard has to come back by hand. */}
          <ContextMenuItem
            onClick={() => (previewing ? void copyPreviewSelection() : runEditorAction("editor.action.clipboardCopyAction"))}
          >
            <Copy />
            {strings.copySelection}
            {/* eslint-disable-next-line no-restricted-syntax -- keyboard shortcut, not prose */}
            <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem disabled={previewing} onClick={() => runEditorAction("editor.action.selectAll")}>
            {strings.selectAll}
            {/* eslint-disable-next-line no-restricted-syntax -- keyboard shortcut, not prose */}
            <ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => void copyAbsolutePath()}>
            <Copy />
            {strings.copyPath}
          </ContextMenuItem>
          <ContextMenuItem disabled={Boolean(external)} onClick={() => void copyRelativePath()}>
            <Copy />
            {strings.copyRelativePath}
          </ContextMenuItem>
          <ContextMenuItem disabled={Boolean(external)} onClick={() => void showInFolder()}>
            <ExternalLink />
            {strings.showInFolder}
          </ContextMenuItem>
        </ContextMenuContent>
          </ContextMenu>
        </div>
      </div>

      {references.status !== "idle" && (
        <ReferencesPicker
          items={references.items}
          loading={references.status === "loading"}
          onPick={(item) => {
            setReferences({ status: "idle", items: [] });
            onOpenLocation?.(item);
          }}
          onClose={() => setReferences({ status: "idle", items: [] })}
          strings={strings}
        />
      )}

      {renamePrompt && (
        <EntryPrompt
          request={{
            title: strings.renameSymbol,
            label: strings.renameSymbolPrompt,
            initialValue: renamePrompt.initialValue,
            confirm: strings.entryPromptConfirm,
            cancel: strings.entryPromptCancel,
          }}
          error={renameError}
          onSubmit={(value) => void submitRename(value)}
          onCancel={() => {
            setRenamePrompt(null);
            setRenameError(null);
          }}
        />
      )}

      {/*
       * The code-action list. Anchored to the editor pane rather than to the
       * caret: Monaco's own widget host is not reachable from here, and a list
       * that reflows with the text is harder to click than one that does not.
       */}
      {actions.status !== "idle" && (
        <div
          className="absolute top-10 left-4 z-40 flex max-h-[50vh] w-[320px] flex-col overflow-auto rounded-md border border-border bg-surface-raised py-1 text-[12px] shadow-[var(--menu-shadow)]"
          role="dialog"
          aria-label={strings.codeActions}
          data-code-actions=""
        >
          {actions.status === "loading" && (
            <p className="px-3 py-1.5 text-muted-foreground">{strings.loading}</p>
          )}
          {actions.status === "ready" && actions.items.length === 0 && (
            <p className="px-3 py-1.5 text-muted-foreground">{strings.codeActionEmpty}</p>
          )}
          {actions.items.map((item, index) => (
            <button
              key={`${index}:${item.title}`}
              type="button"
              disabled={item.unsupported}
              onClick={() => void pickAction(index)}
              title={item.unsupported ? strings.codeActionEmpty : item.title}
              className="truncate px-3 py-1.5 text-left hover:bg-accent/60 disabled:opacity-40"
            >
              {item.title}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setActions({ status: "idle", position: null, items: [] })}
            className="mt-1 border-t border-border/60 px-3 py-1.5 text-left text-muted-foreground hover:bg-accent/60"
          >
            {strings.entryPromptCancel}
          </button>
        </div>
      )}
    </div>
  );
}

/** Clipboard writes fail silently when the window lost focus mid-click. */
async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Nothing to do: the command is a convenience, not a state change.
  }
}

function baseName(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(index + 1) : path;
}

/**
 * Every usable entry of a location-shaped LSP answer.
 *
 * LSP allows three shapes and servers pick freely: a single `Location`, an array
 * of them, or `LocationLink`s that carry `targetUri` / `targetSelectionRange`.
 * Go to definition on a method usually answers with one; references answer with
 * many; both are flattened here so the caller never has to know which it got.
 * Entries without a URI or a line are dropped rather than opened at line 1.
 */
function allLocations(answer: unknown): ReferenceItem[] {
  const entries = Array.isArray(answer) ? answer : answer ? [answer] : [];
  const locations: ReferenceItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const uri = record.targetUri ?? record.uri;
    if (typeof uri !== "string") continue;
    const range = (record.targetSelectionRange ?? record.targetRange ?? record.range) as
      | { start?: { line?: unknown; character?: unknown } }
      | undefined;
    const line = range?.start?.line;
    if (typeof line !== "number") continue;
    const character = range?.start?.character;
    locations.push({
      absolutePath: monaco.Uri.parse(uri).fsPath,
      line: line + 1,
      column: (typeof character === "number" ? character : 0) + 1,
    });
  }
  return locations;
}

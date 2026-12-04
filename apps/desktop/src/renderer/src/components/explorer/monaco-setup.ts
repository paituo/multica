import * as monaco from "monaco-editor";
// `monaco-editor` is an alias for `@codingame/monaco-vscode-editor-api` (see
// `apps/desktop/package.json`): the standalone editor API extracted from
// VS Code, which is what `monaco-languageclient` speaks to. Its `exports` map
// has no `"./*"` wildcard, so every deep specifier must be the full
// `esm/vs/...` path — the old `monaco-editor/editor/editor.worker.js` shorthand
// resolves to nothing here.
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import { MonacoVscodeApiWrapper } from "monaco-languageclient/vscodeApiWrapper";
import getBaseServiceOverride from "@codingame/monaco-vscode-base-service-override";
import getHostServiceOverride from "@codingame/monaco-vscode-host-service-override";

/**
 * Monaco bootstrap for the explorer window.
 *
 * Two things changed when the editor kernel moved from `monaco-editor` to the
 * VS Code services stack:
 *
 * 1. Startup is **asynchronous**. `initialize()` wires the service graph before
 *    the first editor may exist, so `ready` has to be awaited by every caller
 *    that creates an editor, a model or a theme.
 * 2. The runtime is configured as `classic` with the monarch tokenizer, not
 *    `extended` with textmate: the extended profile expects a theme service,
 *    and that service refuses to load without textmate, which drags in the
 *    oniguruma WASM build and its grammars. The explorer needs colour, not
 *    semantic tokens from a grammar.
 *
 * Grammars are not part of the editor API (`./esm/vs/basic-languages/*` maps to
 * an empty module), which is why `@codingame/monaco-vscode-standalone-languages`
 * is imported below: without it every file would render monochrome.
 */

declare global {
  var MonacoEnvironment: monaco.Environment | undefined;
}

// One worker for everything the standalone editor asks for. The explorer has no
// language service of its own — Go symbols arrive over LSP from a real server in
// the main process — so `editorWorkerService` is the only label that is ever
// requested, and `getWorker` covers it.
self.MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  },
};

export const LIGHT_THEME = "multica-light";
export const DARK_THEME = "multica-dark";

/**
 * Monaco only accepts hex / rgba in a theme, while the app's Tailwind v4
 * variables resolve to `oklch(...)`, so the palette is pinned here next to the
 * swatches it imitates rather than converted at runtime.
 */
function defineThemes(): void {
  monaco.editor.defineTheme(LIGHT_THEME, {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#18181b",
      "editorGutter.background": "#ffffff",
      "editorLineNumber.foreground": "#a1a1aa",
      "editorLineNumber.activeForeground": "#52525b",
      // `renderLineHighlight: "line"` needs a colour that is actually visible:
      // it used to be fully transparent, which silently disabled the feature.
      "editor.lineHighlightBackground": "#f4f4f5",
      "editor.lineHighlightBorder": "#00000000",
      "editorStickyScroll.background": "#f4f4f5",
      "editorStickyScrollHoverBackground": "#e4e4e7",
      "editor.selectionBackground": "#3b82f633",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#e4e4e7",
      "editorOverviewRuler.border": "#00000000",
      "diffEditor.insertedLineBackground": "#10b98114",
      "diffEditor.insertedTextBackground": "#10b98133",
      "diffEditor.removedLineBackground": "#ef444414",
      "diffEditor.removedTextBackground": "#ef444433",
      "diffEditor.diagonalFill": "#e4e4e7",
      "diffEditor.unchangedRegionBackground": "#f4f4f5",
      "diffEditor.unchangedRegionForeground": "#71717a",
      "diffEditor.unchangedCodeBackground": "#f4f4f5",
      "scrollbarSlider.background": "#00000014",
      "scrollbarSlider.hoverBackground": "#00000024",
      "scrollbarSlider.activeBackground": "#00000033",
    },
  });

  monaco.editor.defineTheme(DARK_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#09090b",
      "editor.foreground": "#e4e4e7",
      "editorGutter.background": "#09090b",
      "editorLineNumber.foreground": "#52525b",
      "editorLineNumber.activeForeground": "#a1a1aa",
      "editor.lineHighlightBackground": "#18181b",
      "editor.lineHighlightBorder": "#00000000",
      "editorStickyScroll.background": "#18181b",
      "editorStickyScrollHoverBackground": "#27272a",
      "editor.selectionBackground": "#3b82f655",
      "editorWidget.background": "#18181b",
      "editorWidget.border": "#27272a",
      "editorOverviewRuler.border": "#00000000",
      "diffEditor.insertedLineBackground": "#10b9811f",
      "diffEditor.insertedTextBackground": "#10b98140",
      "diffEditor.removedLineBackground": "#ef44441f",
      "diffEditor.removedTextBackground": "#ef444440",
      "diffEditor.diagonalFill": "#27272a",
      "diffEditor.unchangedRegionBackground": "#18181b",
      "diffEditor.unchangedRegionForeground": "#a1a1aa",
      "diffEditor.unchangedCodeBackground": "#18181b",
      "scrollbarSlider.background": "#ffffff14",
      "scrollbarSlider.hoverBackground": "#ffffff24",
      "scrollbarSlider.activeBackground": "#ffffff33",
    },
  });
}

/**
 * Resolves once the editor may be used.
 *
 * Skipped under Vitest: `initialize()` builds a service graph around workers and
 * layout that jsdom does not have, and the component tests below this module
 * assert DOM, not colour. The promise still resolves there, so a component that
 * awaits it behaves the same.
 */
async function boot(): Promise<void> {
  const api = new MonacoVscodeApiWrapper({
    $type: "classic",
    viewsConfig: { $type: "EditorService" },
    serviceOverrides: {
      ...getBaseServiceOverride(),
      ...getHostServiceOverride(),
    },
    // The editor service ships by default and only matters when a VS Code
    // component asks to open an editor; nothing in this window does, but the
    // wrapper requires the view config to be explicit.
    advanced: { loadExtensionServices: false },
    // Undefined would make the wrapper install its own factory with no loaders,
    // which overwrites the `MonacoEnvironment` above with one that resolves to
    // `undefined` URLs. A no-op keeps the worker we already built.
    monacoWorkerFactory: () => {},
  });
  await api.start();
  // Registers the monarch grammars for the ~50 languages `languageFor` maps.
  await import("@codingame/monaco-vscode-standalone-languages");
  defineThemes();
}

export const ready: Promise<void> =
  typeof Worker === "undefined" || import.meta.env.MODE === "test"
    ? Promise.resolve()
    : boot();

/** `html.dark` is what next-themes toggles; the explorer window inherits it. */
export function currentThemeName(): string {
  return document.documentElement.classList.contains("dark") ? DARK_THEME : LIGHT_THEME;
}

/**
 * Language detection lives in `./languages` so it can be unit-tested without
 * booting Monaco (this module creates a worker and defines themes on import).
 * Re-exported here because every viewer already imports from this module.
 */
export { languageFor, MONACO_LANGUAGE_IDS } from "./languages";

/** Shared options so the inline and side-by-side editors cannot drift apart. */
export const BASE_EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  readOnly: true,
  domReadOnly: true,
  /**
   * The editor features below are VS Code's defaults, restored one by one.
   *
   * An earlier revision turned all of them off with the note "the explorer has
   * its own gutter and overview ruler; Monaco's equivalents would duplicate
   * them". That was rationalisation, not a reason: this window is a *reader*,
   * and folding, sticky scroll, occurrence highlighting, the current-line
   * highlight, bracket guides and the minimap are what make long code readable
   * there. Nothing here duplicates a hand-drawn gutter — the gutter is Monaco's
   * own line numbers.
   *
   * `glyphMargin` stays off: it exists for breakpoints and diagnostic icons,
   * neither of which is drawn yet.
   */
  minimap: {
    enabled: true,
    // Glyph shapes instead of characters: a 6 px column cannot render glyphs.
    renderCharacters: false,
    maxColumn: 100,
    showSlider: "mouseover",
  },
  glyphMargin: false,
  folding: true,
  foldingHighlight: true,
  /** VS Code: the chevrons appear on hover, keeping the gutter quiet. */
  showFoldingControls: "mouseover",
  lineDecorationsWidth: 4,
  lineNumbersMinChars: 3,
  renderLineHighlight: "line",
  scrollBeyondLastLine: false,
  contextmenu: false,
  occurrencesHighlight: "singleFile",
  selectionHighlight: true,
  bracketPairColorization: { enabled: true },
  guides: {
    indentation: true,
    bracketPairs: true,
    highlightActiveIndentation: true,
  },
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  /**
   * Off while no language service answers for this document. A Go file gets
   * hints from gopls only once a language client is attached to its model;
   * leaving it on globally would ask every other language for hints nobody
   * serves.
   */
  inlayHints: { enabled: "off" },
  /**
   * gopls sends `semanticTokens/full` and the client registers the provider,
   * but Monaco paints those tokens only when this option is on — its default is
   * `configuredByTheme`, and the two themes below are `IStandaloneThemeData`,
   * which has no `semanticHighlighting` field at all. Without this, every
   * parameter and local rendered in the monarch colour.
   */
  "semanticHighlighting.enabled": true,
  /** VS Code's own hover delay. `enabled` is a string in this API. */
  hover: { enabled: "on", delay: 300 },
  // `automaticLayout` is a ResizeObserver under the hood. It is what makes a
  // window resize re-wrap and re-measure the diff, which the hand-written
  // renderer had to do by hand and got wrong.
  automaticLayout: true,
  scrollbar: {
    verticalScrollbarSize: 10,
    horizontalScrollbarSize: 10,
    useShadows: false,
    alwaysConsumeMouseWheel: false,
  },
  padding: { top: 6, bottom: 6 },
  stickyScroll: { enabled: true, maxLineCount: 5 },
};

export { monaco };

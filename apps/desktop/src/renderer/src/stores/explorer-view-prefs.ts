import { create } from "zustand";

/**
 * View preferences for the explorer window (font size, word wrap, change-list
 * layout).
 *
 * Kept as its own store rather than explorer-tabs because these are window-wide
 * reader settings shared by every file/diff tab: zooming one tab should zoom the
 * next one too, otherwise the window feels inconsistent. Persisted to a single
 * global key (not per issue) — a developer who prefers 14 px wants 14 px in every
 * task.
 */

export const MIN_CODE_FONT_SIZE = 9;
export const MAX_CODE_FONT_SIZE = 22;
export const DEFAULT_CODE_FONT_SIZE = 12;

export type ChangesViewMode = "list" | "tree";

/**
 * VS Code's three `renderWhitespace` states. `selection` is its default, and
 * the reason it is not `none`: a file that mixes tabs and spaces is
 * unreadable until you can see which is which.
 */
export type WhitespaceMode = "none" | "selection" | "all";

/**
 * `editor.lineNumbers`. `relative` is what VS Code's vim users live in, and it
 * is the one mode that makes `12j`-style motion possible.
 */
export type LineNumberMode = "on" | "relative" | "off";

/**
 * Diff presentation, mirroring VS Code's diff editor: side-by-side is the
 * default there and inline is the fallback when the editor is too narrow.
 */
export type DiffLayout = "split" | "inline";

/** Below this width a two-column diff cannot show a useful amount of code. */
export const SPLIT_MIN_WIDTH = 640;

/**
 * Bounds for the file/changes sidebar.
 *
 * It used to be a hard 280 px, which is comfortably wide for file names and far
 * too narrow for `path/to/thing.test.tsx`, so the only recourse was a wider
 * window. The floor keeps the tree readable; the ceiling keeps the viewer from
 * being squeezed out in a 900 px-wide window (the window's `minWidth`).
 */
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 560;
export const DEFAULT_SIDEBAR_WIDTH = 280;

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

type Stored = {
  codeFontSize: number;
  wordWrap: boolean;
  changesView: ChangesViewMode;
  diffLayout: DiffLayout;
  /**
   * VS Code's `diffEditor.ignoreTrimWhitespace`, which defaults to **true**:
   * a line that only differs in trailing whitespace is not a change. Kept on by
   * default for the same reason VS Code does it — it is what makes reformatting
   * commits readable.
   */
  ignoreTrimWhitespace: boolean;
  /**
   * Collapse runs of unchanged lines into a clickable band. On by default here,
   * unlike VS Code, because this window is for reviewing a change set rather
   * than reading a whole file; `minimumLineCount` keeps small files untouched.
   */
  collapseUnchanged: boolean;
  /**
   * Show markdown files rendered instead of as source. Off by default, as in
   * VS Code, where opening a `.md` gives you the text and the preview is a
   * deliberate act (`Ctrl+Shift+V`).
   */
  markdownPreview: boolean;
  /**
   * VS Code's `scm.showUntrackedFiles`, default on. Untracked files are the
   * noisiest part of a fresh working tree (build output, scratch scripts), so
   * hiding them is a common way to read a change set.
   */
  showUntracked: boolean;
  /** Width of the file/changes sidebar, in CSS pixels. */
  sidebarWidth: number;
  /**
   * `editor.renderWhitespace`. Was missing entirely, so a file indented with
   * tabs looked identical to one indented with spaces.
   */
  renderWhitespace: WhitespaceMode;
  /** `editor.lineNumbers`. */
  lineNumbers: LineNumberMode;
  /**
   * GitLens-style inline blame: "author · when · summary" at the end of each
   * line.
   *
   * Off by default, unlike the other view switches, because it is not free: the
   * annotation costs one `git blame` per file opened, and it makes a line of
   * code end somewhere other than the code. A reader who wants it turns it on
   * once and it stays on for every tab.
   */
  blame: boolean;
};

const STORAGE_KEY = "multica_explorer_view_prefs";

const DEFAULTS: Stored = {
  codeFontSize: DEFAULT_CODE_FONT_SIZE,
  wordWrap: true,
  changesView: "list",
  diffLayout: "split",
  ignoreTrimWhitespace: true,
  collapseUnchanged: true,
  markdownPreview: false,
  showUntracked: true,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  renderWhitespace: "selection",
  lineNumbers: "on",
  blame: false,
};

export function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CODE_FONT_SIZE;
  return Math.min(MAX_CODE_FONT_SIZE, Math.max(MIN_CODE_FONT_SIZE, Math.round(value)));
}

function isWhitespaceMode(value: unknown): value is WhitespaceMode {
  return value === "none" || value === "selection" || value === "all";
}

function isLineNumberMode(value: unknown): value is LineNumberMode {
  return value === "on" || value === "relative" || value === "off";
}

export function readViewPrefs(): Stored {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof Stored, unknown>>;
    return {
      codeFontSize: clampFontSize(
        typeof parsed.codeFontSize === "number" ? parsed.codeFontSize : DEFAULTS.codeFontSize,
      ),
      wordWrap: typeof parsed.wordWrap === "boolean" ? parsed.wordWrap : DEFAULTS.wordWrap,
      changesView: parsed.changesView === "tree" ? "tree" : "list",
      diffLayout: parsed.diffLayout === "inline" ? "inline" : "split",
      ignoreTrimWhitespace:
        typeof parsed.ignoreTrimWhitespace === "boolean"
          ? parsed.ignoreTrimWhitespace
          : DEFAULTS.ignoreTrimWhitespace,
      collapseUnchanged:
        typeof parsed.collapseUnchanged === "boolean"
          ? parsed.collapseUnchanged
          : DEFAULTS.collapseUnchanged,
      markdownPreview:
        typeof parsed.markdownPreview === "boolean" ? parsed.markdownPreview : DEFAULTS.markdownPreview,
      showUntracked:
        typeof parsed.showUntracked === "boolean" ? parsed.showUntracked : DEFAULTS.showUntracked,
      sidebarWidth: clampSidebarWidth(
        typeof parsed.sidebarWidth === "number" ? parsed.sidebarWidth : DEFAULTS.sidebarWidth,
      ),
      renderWhitespace: isWhitespaceMode(parsed.renderWhitespace)
        ? parsed.renderWhitespace
        : DEFAULTS.renderWhitespace,
      lineNumbers: isLineNumberMode(parsed.lineNumbers) ? parsed.lineNumbers : DEFAULTS.lineNumbers,
      blame: typeof parsed.blame === "boolean" ? parsed.blame : DEFAULTS.blame,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeViewPrefs(state: Stored): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Reader settings are a convenience; losing them is not a failure.
  }
}

type ExplorerViewPrefsState = Stored & {
  setCodeFontSize: (size: number) => void;
  /** `step > 0` zooms in, `step < 0` zooms out. */
  zoomCode: (step: number) => void;
  resetCodeFontSize: () => void;
  setWordWrap: (wrap: boolean) => void;
  toggleWordWrap: () => void;
  setChangesView: (mode: ChangesViewMode) => void;
  setDiffLayout: (layout: DiffLayout) => void;
  toggleDiffLayout: () => void;
  setIgnoreTrimWhitespace: (value: boolean) => void;
  toggleIgnoreTrimWhitespace: () => void;
  setCollapseUnchanged: (value: boolean) => void;
  toggleCollapseUnchanged: () => void;
  setMarkdownPreview: (value: boolean) => void;
  toggleMarkdownPreview: () => void;
  setShowUntracked: (value: boolean) => void;
  toggleShowUntracked: () => void;
  setSidebarWidth: (width: number) => void;
  resetSidebarWidth: () => void;
  setRenderWhitespace: (mode: WhitespaceMode) => void;
  /** `none → selection → all → none`, the order VS Code's menu lists them in. */
  cycleRenderWhitespace: () => void;
  setLineNumbers: (mode: LineNumberMode) => void;
  /** `on → relative → off → on`. */
  cycleLineNumbers: () => void;
  setBlame: (value: boolean) => void;
  toggleBlame: () => void;
};

const initial = readViewPrefs();

export const useExplorerViewPrefs = create<ExplorerViewPrefsState>((set, get) => ({
  ...initial,
  setCodeFontSize: (size) => {
    const codeFontSize = clampFontSize(size);
    if (codeFontSize === get().codeFontSize) return;
    set({ codeFontSize });
    writeViewPrefs({ ...get(), codeFontSize });
  },
  zoomCode: (step) => get().setCodeFontSize(get().codeFontSize + step),
  resetCodeFontSize: () => get().setCodeFontSize(DEFAULT_CODE_FONT_SIZE),
  setWordWrap: (wordWrap) => {
    if (wordWrap === get().wordWrap) return;
    set({ wordWrap });
    writeViewPrefs({ ...get(), wordWrap });
  },
  toggleWordWrap: () => get().setWordWrap(!get().wordWrap),
  setChangesView: (changesView) => {
    if (changesView === get().changesView) return;
    set({ changesView });
    writeViewPrefs({ ...get(), changesView });
  },
  setDiffLayout: (diffLayout) => {
    if (diffLayout === get().diffLayout) return;
    set({ diffLayout });
    writeViewPrefs({ ...get(), diffLayout });
  },
  toggleDiffLayout: () => get().setDiffLayout(get().diffLayout === "split" ? "inline" : "split"),
  setIgnoreTrimWhitespace: (ignoreTrimWhitespace) => {
    if (ignoreTrimWhitespace === get().ignoreTrimWhitespace) return;
    set({ ignoreTrimWhitespace });
    writeViewPrefs({ ...get(), ignoreTrimWhitespace });
  },
  toggleIgnoreTrimWhitespace: () => get().setIgnoreTrimWhitespace(!get().ignoreTrimWhitespace),
  setCollapseUnchanged: (collapseUnchanged) => {
    if (collapseUnchanged === get().collapseUnchanged) return;
    set({ collapseUnchanged });
    writeViewPrefs({ ...get(), collapseUnchanged });
  },
  toggleCollapseUnchanged: () => get().setCollapseUnchanged(!get().collapseUnchanged),
  setMarkdownPreview: (markdownPreview) => {
    if (markdownPreview === get().markdownPreview) return;
    set({ markdownPreview });
    writeViewPrefs({ ...get(), markdownPreview });
  },
  toggleMarkdownPreview: () => get().setMarkdownPreview(!get().markdownPreview),
  setShowUntracked: (showUntracked) => {
    if (showUntracked === get().showUntracked) return;
    set({ showUntracked });
    writeViewPrefs({ ...get(), showUntracked });
  },
  toggleShowUntracked: () => get().setShowUntracked(!get().showUntracked),
  setSidebarWidth: (width) => {
    const sidebarWidth = clampSidebarWidth(width);
    if (sidebarWidth === get().sidebarWidth) return;
    set({ sidebarWidth });
    writeViewPrefs({ ...get(), sidebarWidth });
  },
  resetSidebarWidth: () => get().setSidebarWidth(DEFAULT_SIDEBAR_WIDTH),
  setRenderWhitespace: (renderWhitespace) => {
    if (renderWhitespace === get().renderWhitespace) return;
    set({ renderWhitespace });
    writeViewPrefs({ ...get(), renderWhitespace });
  },
  cycleRenderWhitespace: () => {
    const order: WhitespaceMode[] = ["none", "selection", "all"];
    const next = order[(order.indexOf(get().renderWhitespace) + 1) % order.length];
    // `order` is exhaustive, so `next` is always defined; the fallback keeps
    // `noUncheckedIndexedAccess` happy without a cast.
    get().setRenderWhitespace(next ?? "selection");
  },
  setLineNumbers: (lineNumbers) => {
    if (lineNumbers === get().lineNumbers) return;
    set({ lineNumbers });
    writeViewPrefs({ ...get(), lineNumbers });
  },
  cycleLineNumbers: () => {
    const order: LineNumberMode[] = ["on", "relative", "off"];
    const next = order[(order.indexOf(get().lineNumbers) + 1) % order.length];
    get().setLineNumbers(next ?? "on");
  },
  setBlame: (blame) => {
    if (blame === get().blame) return;
    set({ blame });
    writeViewPrefs({ ...get(), blame });
  },
  toggleBlame: () => get().setBlame(!get().blame),
}));

/** Percentage shown in the toolbar; 12 px is the reference size. */
export function fontSizePercent(size: number): number {
  return Math.round((size / DEFAULT_CODE_FONT_SIZE) * 100);
}

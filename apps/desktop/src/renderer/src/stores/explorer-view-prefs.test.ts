import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_CODE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  clampFontSize,
  clampSidebarWidth,
  fontSizePercent,
  readViewPrefs,
  useExplorerViewPrefs,
} from "./explorer-view-prefs";

beforeEach(() => {
  window.localStorage.clear();
  useExplorerViewPrefs.setState({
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
  });
});

describe("clampFontSize", () => {
  it("keeps the value inside the readable range", () => {
    expect(clampFontSize(4)).toBe(MIN_CODE_FONT_SIZE);
    expect(clampFontSize(80)).toBe(MAX_CODE_FONT_SIZE);
    expect(clampFontSize(13.4)).toBe(13);
  });

  it("falls back to the default for non-finite input", () => {
    expect(clampFontSize(Number.NaN)).toBe(DEFAULT_CODE_FONT_SIZE);
  });
});

describe("useExplorerViewPrefs", () => {
  it("steps the font size and persists it", () => {
    useExplorerViewPrefs.getState().zoomCode(1);
    useExplorerViewPrefs.getState().zoomCode(1);
    expect(useExplorerViewPrefs.getState().codeFontSize).toBe(DEFAULT_CODE_FONT_SIZE + 2);

    const stored = JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}");
    expect(stored.codeFontSize).toBe(DEFAULT_CODE_FONT_SIZE + 2);
  });

  it("never zooms past the bounds", () => {
    for (let index = 0; index < 40; index += 1) useExplorerViewPrefs.getState().zoomCode(1);
    expect(useExplorerViewPrefs.getState().codeFontSize).toBe(MAX_CODE_FONT_SIZE);
    for (let index = 0; index < 40; index += 1) useExplorerViewPrefs.getState().zoomCode(-1);
    expect(useExplorerViewPrefs.getState().codeFontSize).toBe(MIN_CODE_FONT_SIZE);
  });

  it("toggles word wrap and switches the change-list layout", () => {
    useExplorerViewPrefs.getState().toggleWordWrap();
    useExplorerViewPrefs.getState().setChangesView("tree");
    const stored = JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}");
    expect(stored.wordWrap).toBe(false);
    expect(stored.changesView).toBe("tree");
  });

  it("restores a sane subset from storage", () => {
    window.localStorage.setItem(
      "multica_explorer_view_prefs",
      JSON.stringify({ codeFontSize: 500, wordWrap: false, changesView: "tree" }),
    );
    expect(readViewPrefs()).toEqual({
      codeFontSize: MAX_CODE_FONT_SIZE,
      wordWrap: false,
      changesView: "tree",
      diffLayout: "split",
      ignoreTrimWhitespace: true,
      collapseUnchanged: true,
      markdownPreview: false,
      showUntracked: true,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      renderWhitespace: "selection",
      lineNumbers: "on",
      blame: false,
    });
  });

  it("keeps inline blame off until it is asked for, and then remembers it", () => {
    // It is not free: one `git blame` per file opened, and the annotation makes
    // a line of code end somewhere other than the code.
    expect(readViewPrefs().blame).toBe(false);

    useExplorerViewPrefs.getState().toggleBlame();
    expect(useExplorerViewPrefs.getState().blame).toBe(true);
    expect(readViewPrefs().blame).toBe(true);

    // A stored non-boolean is ignored rather than coerced.
    window.localStorage.setItem("multica_explorer_view_prefs", JSON.stringify({ blame: "yes" }));
    expect(readViewPrefs().blame).toBe(false);
  });

  it("remembers the sidebar width, and clamps a stored one", () => {
    useExplorerViewPrefs.getState().setSidebarWidth(412);
    expect(readViewPrefs().sidebarWidth).toBe(412);
    expect(
      JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}").sidebarWidth,
    ).toBe(412);

    // A value written by an older build, or hand-edited, must not leave the
    // sidebar at a width the viewer cannot survive.
    window.localStorage.setItem(
      "multica_explorer_view_prefs",
      JSON.stringify({ sidebarWidth: 4_000 }),
    );
    expect(readViewPrefs().sidebarWidth).toBe(560);
    expect(clampSidebarWidth(4_000)).toBe(560);

    useExplorerViewPrefs.getState().resetSidebarWidth();
    expect(useExplorerViewPrefs.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("remembers the untracked-files switch", () => {
    useExplorerViewPrefs.getState().toggleShowUntracked();
    expect(useExplorerViewPrefs.getState().showUntracked).toBe(false);
    // A stored `false` must survive; falling back to the default would silently
    // put the untracked noise back into the change list.
    expect(readViewPrefs().showUntracked).toBe(false);
  });

  it("remembers the markdown preview switch and ignores a non-boolean one", () => {
    useExplorerViewPrefs.getState().toggleMarkdownPreview();
    expect(useExplorerViewPrefs.getState().markdownPreview).toBe(true);
    expect(readViewPrefs().markdownPreview).toBe(true);

    window.localStorage.setItem(
      "multica_explorer_view_prefs",
      JSON.stringify({ markdownPreview: "yes" }),
    );
    // Anything that is not a boolean falls back to `false`, i.e. source first.
    expect(readViewPrefs().markdownPreview).toBe(false);
  });

  it("remembers the diff-specific toggles", () => {
    useExplorerViewPrefs.getState().toggleIgnoreTrimWhitespace();
    useExplorerViewPrefs.getState().toggleCollapseUnchanged();
    expect(useExplorerViewPrefs.getState().ignoreTrimWhitespace).toBe(false);
    expect(useExplorerViewPrefs.getState().collapseUnchanged).toBe(false);

    const stored = JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}");
    expect(stored.ignoreTrimWhitespace).toBe(false);
    expect(stored.collapseUnchanged).toBe(false);

    // A stored `false` has to survive the round trip; reading it back as the
    // default `true` would silently re-enable what the reader turned off.
    expect(readViewPrefs().ignoreTrimWhitespace).toBe(false);
    expect(readViewPrefs().collapseUnchanged).toBe(false);
  });

  it("remembers the diff layout and flips it", () => {
    useExplorerViewPrefs.getState().toggleDiffLayout();
    expect(useExplorerViewPrefs.getState().diffLayout).toBe("inline");

    const stored = JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}");
    expect(stored.diffLayout).toBe("inline");
  });

  it("falls back to side-by-side for an unknown layout value", () => {
    window.localStorage.setItem("multica_explorer_view_prefs", JSON.stringify({ diffLayout: "triple" }));
    expect(readViewPrefs().diffLayout).toBe("split");
  });

  it("survives corrupt storage", () => {
    window.localStorage.setItem("multica_explorer_view_prefs", "{oops");
    expect(readViewPrefs().codeFontSize).toBe(DEFAULT_CODE_FONT_SIZE);
  });
});

describe("whitespace and line-number switches", () => {
  it("cycles whitespace in VS Code's menu order and wraps around", () => {
    const { cycleRenderWhitespace } = useExplorerViewPrefs.getState();
    // The stored default is `selection`, which sits in the middle of the cycle,
    // so the first click goes forward to `all` rather than back to `none`.
    cycleRenderWhitespace();
    expect(useExplorerViewPrefs.getState().renderWhitespace).toBe("all");
    cycleRenderWhitespace();
    expect(useExplorerViewPrefs.getState().renderWhitespace).toBe("none");
    cycleRenderWhitespace();
    expect(useExplorerViewPrefs.getState().renderWhitespace).toBe("selection");
  });

  it("cycles the line-number mode on → relative → off → on", () => {
    const { cycleLineNumbers } = useExplorerViewPrefs.getState();
    cycleLineNumbers();
    expect(useExplorerViewPrefs.getState().lineNumbers).toBe("relative");
    cycleLineNumbers();
    expect(useExplorerViewPrefs.getState().lineNumbers).toBe("off");
    cycleLineNumbers();
    expect(useExplorerViewPrefs.getState().lineNumbers).toBe("on");
  });

  it("persists both, because a reader's view state must outlive the tab", () => {
    useExplorerViewPrefs.getState().setRenderWhitespace("all");
    useExplorerViewPrefs.getState().setLineNumbers("relative");
    const stored = JSON.parse(window.localStorage.getItem("multica_explorer_view_prefs") ?? "{}");
    expect(stored.renderWhitespace).toBe("all");
    expect(stored.lineNumbers).toBe("relative");
    expect(readViewPrefs().renderWhitespace).toBe("all");
    expect(readViewPrefs().lineNumbers).toBe("relative");
  });

  it("rejects a stored value from neither enum instead of passing it to Monaco", () => {
    // Monaco silently ignores an unknown `renderWhitespace`, so a bad value that
    // reached `updateOptions` would look like "the switch does nothing".
    window.localStorage.setItem(
      "multica_explorer_view_prefs",
      JSON.stringify({ renderWhitespace: "bogus", lineNumbers: "sometimes" }),
    );
    expect(readViewPrefs().renderWhitespace).toBe("selection");
    expect(readViewPrefs().lineNumbers).toBe("on");
  });

  it("does not rewrite storage when the mode is unchanged", () => {
    const { setRenderWhitespace } = useExplorerViewPrefs.getState();
    setRenderWhitespace("all");
    window.localStorage.clear();
    setRenderWhitespace("all");
    expect(window.localStorage.getItem("multica_explorer_view_prefs")).toBeNull();
  });
});

describe("fontSizePercent", () => {
  it("reports 12 px as 100%", () => {
    expect(fontSizePercent(DEFAULT_CODE_FONT_SIZE)).toBe(100);
    expect(fontSizePercent(DEFAULT_CODE_FONT_SIZE * 1.5)).toBe(150);
  });
});

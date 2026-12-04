import type { ReactNode } from "react";
import { ChevronsUpDown, Code, Columns2, Eye, Hash, ListTree, Minus, Plus, Rows3, Space, UserRound, WrapText } from "@multica/ui/icons";
import { fontSizePercent, useExplorerViewPrefs, type DiffLayout } from "@/stores/explorer-view-prefs";
import type { ExplorerStrings } from "./strings";

/**
 * Shared header for the read-only code surfaces (file viewer and diff view).
 *
 * The arrangement follows VS Code's diff toolbar: change navigation on the
 * left, then the view switches on the right (side-by-side / inline), then wrap,
 * then the font size — most-used first from the outside in, so the controls
 * that change least sit closest to the edge.
 */
export function CodeToolbar({
  strings,
  leading,
  layoutToggle,
  previewToggle,
  outlineToggle,
  textViewToggles,
  blameToggle,
}: {
  strings: ExplorerStrings;
  /** Left-hand cluster, e.g. diff hunk navigation. */
  leading?: ReactNode;
  /** Renders the side-by-side / inline switch. Diff view only. */
  layoutToggle?: { layout: DiffLayout; splitViable: boolean };
  /**
   * Renders the source / preview switch. File view only, and only for files
   * that have a rendered form (markdown) — VS Code shows the preview button in
   * the editor title bar for exactly those.
   */
  previewToggle?: { previewing: boolean; onChange: (previewing: boolean) => void };
  /** Renders the symbol-picker button. File view only, and only when a symbol source exists. */
  outlineToggle?: { onOpen: () => void };
  /**
   * Renders VS Code's two "view" switches — whitespace rendering and the line
   * number mode. File view only: in a diff the whitespace switch already means
   * `ignoreTrimWhitespace`, and two buttons with the same icon doing different
   * things is worse than one.
   */
  textViewToggles?: boolean;
  /**
   * Renders the inline-blame switch. File view only, and only for a document
   * that has history to read — `available: false` means blame was asked for and
   * git refused, which the tooltip says out loud instead of showing an "on"
   * button that produces nothing.
   */
  blameToggle?: { on: boolean; available: boolean };
}) {
  const fontSize = useExplorerViewPrefs((state) => state.codeFontSize);
  const zoomCode = useExplorerViewPrefs((state) => state.zoomCode);
  const resetCodeFontSize = useExplorerViewPrefs((state) => state.resetCodeFontSize);
  const wordWrap = useExplorerViewPrefs((state) => state.wordWrap);
  const toggleWordWrap = useExplorerViewPrefs((state) => state.toggleWordWrap);
  const setDiffLayout = useExplorerViewPrefs((state) => state.setDiffLayout);
  const ignoreTrimWhitespace = useExplorerViewPrefs((state) => state.ignoreTrimWhitespace);
  const toggleIgnoreTrimWhitespace = useExplorerViewPrefs((state) => state.toggleIgnoreTrimWhitespace);
  const collapseUnchanged = useExplorerViewPrefs((state) => state.collapseUnchanged);
  const toggleCollapseUnchanged = useExplorerViewPrefs((state) => state.toggleCollapseUnchanged);
  const renderWhitespace = useExplorerViewPrefs((state) => state.renderWhitespace);
  const cycleRenderWhitespace = useExplorerViewPrefs((state) => state.cycleRenderWhitespace);
  const lineNumbers = useExplorerViewPrefs((state) => state.lineNumbers);
  const cycleLineNumbers = useExplorerViewPrefs((state) => state.cycleLineNumbers);
  const toggleBlame = useExplorerViewPrefs((state) => state.toggleBlame);

  /**
   * The label is the current state, not the command: these are three-state
   * switches, and a static "whitespace" tooltip would leave the reader guessing
   * which of the three they are looking at.
   */
  const whitespaceLabel =
    renderWhitespace === "all"
      ? strings.whitespaceAll
      : renderWhitespace === "selection"
        ? strings.whitespaceSelection
        : strings.whitespaceNone;
  const lineNumberLabel =
    lineNumbers === "relative"
      ? strings.lineNumbersRelative
      : lineNumbers === "off"
        ? strings.lineNumbersOff
        : strings.lineNumbersOn;

  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2 text-[11px] text-muted-foreground">
      {leading}
      <div className="ml-auto flex items-center gap-0.5">
        {previewToggle && (
          <div className="flex items-center rounded-md bg-muted/50 p-0.5">
            <ToolbarButton
              label={strings.viewSource}
              onClick={() => previewToggle.onChange(false)}
              pressed={!previewToggle.previewing}
            >
              <Code className="size-3" aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              label={strings.viewPreview}
              title={strings.previewShortcut}
              onClick={() => previewToggle.onChange(true)}
              pressed={previewToggle.previewing}
            >
              <Eye className="size-3" aria-hidden="true" />
            </ToolbarButton>
          </div>
        )}
        {layoutToggle && (
          <div className="flex items-center rounded-md bg-muted/50 p-0.5">
            <ToolbarButton
              label={layoutToggle.splitViable ? strings.sideBySide : strings.splitTooNarrow}
              onClick={() => setDiffLayout("split")}
              pressed={layoutToggle.layout === "split"}
              disabled={!layoutToggle.splitViable}
            >
              <Columns2 className="size-3" aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              label={strings.inlineView}
              onClick={() => setDiffLayout("inline")}
              pressed={layoutToggle.layout === "inline"}
            >
              <Rows3 className="size-3" aria-hidden="true" />
            </ToolbarButton>
          </div>
        )}
        {outlineToggle && (
          <ToolbarButton
            label={strings.outlineToggle}
            title={strings.outlineToggle}
            onClick={outlineToggle.onOpen}
          >
            <ListTree className="size-3" aria-hidden="true" />
          </ToolbarButton>
        )}
        {blameToggle && (
          <ToolbarButton
            label={blameToggle.available ? strings.blame : strings.blameUnavailable}
            onClick={toggleBlame}
            pressed={blameToggle.on && blameToggle.available}
            disabled={!blameToggle.available}
          >
            <UserRound className="size-3" aria-hidden="true" />
          </ToolbarButton>
        )}
        <ToolbarButton label={strings.wordWrap} onClick={toggleWordWrap} pressed={wordWrap}>
          <WrapText className="size-3" aria-hidden="true" />
        </ToolbarButton>
        {textViewToggles && (
          <>
            <ToolbarButton
              label={whitespaceLabel}
              onClick={cycleRenderWhitespace}
              pressed={renderWhitespace !== "none"}
            >
              <Space className="size-3" aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              label={lineNumberLabel}
              onClick={cycleLineNumbers}
              pressed={lineNumbers === "on"}
            >
              <Hash className="size-3" aria-hidden="true" />
            </ToolbarButton>
          </>
        )}
        {layoutToggle && (
          <>
            <ToolbarButton
              label={strings.collapseUnchanged}
              onClick={toggleCollapseUnchanged}
              pressed={collapseUnchanged}
            >
              <ChevronsUpDown className="size-3" aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              label={strings.ignoreWhitespace}
              onClick={toggleIgnoreTrimWhitespace}
              pressed={ignoreTrimWhitespace}
            >
              <Space className="size-3" aria-hidden="true" />
            </ToolbarButton>
          </>
        )}
        <span className="mx-1 h-3 w-px bg-border" aria-hidden="true" />
        <ToolbarButton label={strings.zoomOut} onClick={() => zoomCode(-1)}>
          <Minus className="size-3" aria-hidden="true" />
        </ToolbarButton>
        <button
          type="button"
          onClick={resetCodeFontSize}
          title={strings.zoomReset}
          className="min-w-[38px] rounded px-1 py-0.5 tabular-nums hover:bg-accent"
        >
          {fontSizePercent(fontSize)}%
        </button>
        <ToolbarButton label={strings.zoomIn} onClick={() => zoomCode(1)}>
          <Plus className="size-3" aria-hidden="true" />
        </ToolbarButton>
      </div>
    </div>
  );
}

function ToolbarButton({
  label,
  title,
  onClick,
  pressed,
  disabled,
  children,
}: {
  label: string;
  /** Tooltip when it should say more than the accessible name (e.g. a shortcut). */
  title?: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title ?? label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      className={[
        "rounded p-1 hover:bg-accent",
        pressed ? "text-foreground" : "text-muted-foreground",
        disabled ? "pointer-events-none opacity-40" : "",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

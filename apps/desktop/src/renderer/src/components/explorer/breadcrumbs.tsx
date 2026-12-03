import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronRight, ListTree } from "@multica/ui/icons";
import type { OutlineNode } from "./document-symbols";
import { symbolGlyph } from "./document-symbols";
import type { ExplorerStrings } from "./strings";
import { SymbolPicker } from "./symbol-picker";

/**
 * The trail above the editor: where this file sits, and which symbols the caret
 * is inside.
 *
 * Modelled on VS Code's breadcrumbs (`breadcrumbsControl.ts`): every segment is
 * a dropdown. Clicking the file segment lists the document's symbols, clicking a
 * symbol segment opens the same list with the caret's symbol highlighted; the
 * `…`-style button at the right end is the same picker, which is also what
 * `Ctrl+Shift+O` opens. The trailing segment is therefore always the name of the
 * function the caret is in, and it follows the cursor.
 *
 * The one deliberate simplification: VS Code's *file* segment lists sibling
 * files (it is the quick-open for that folder). This window has no quick-open
 * surface to hand them to, and a list that leads nowhere is worse than a list of
 * symbols — so both kinds of segment open the symbol list.
 */
export function Breadcrumbs({
  path,
  chain,
  activeLine,
  symbols,
  onReveal,
  strings,
  hint,
  openSignal = 0,
}: {
  path: string;
  /** Outermost first; empty when the caret is outside any symbol. */
  chain: OutlineNode[];
  /** 0-based caret line, so the picker starts on the symbol being read. */
  activeLine: number | null;
  /** The whole outline, for the picker. */
  symbols: OutlineNode[];
  onReveal: (line: number, column: number) => void;
  strings: ExplorerStrings;
  /** Trailing status text, e.g. why the symbol chain is missing. */
  hint?: string | null;
  /** Bump to open the picker from outside (toolbar button, Ctrl+Shift+O). */
  openSignal?: number;
}) {
  // Both separators: an external file's path is Windows-style on Windows.
  const segments = path.split(/[\\/]/).filter(Boolean);
  const fileName = segments.at(-1) ?? path;
  const directories = segments.slice(0, -1);

  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const seenSignal = useRef(openSignal);

  useEffect(() => {
    if (openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);

  useDismissOnOutsideClick(open, rowRef, () => setOpen(false));

  const canPick = symbols.length > 0;
  const openPicker = () => {
    if (canPick) setOpen((value) => !value);
  };

  return (
    <div
      ref={rowRef}
      className="relative flex h-6 shrink-0 items-center gap-0.5 overflow-visible border-b border-border/40 px-2 text-[11px] text-muted-foreground"
      data-breadcrumbs=""
    >
      {/* Directories are context, not targets — the trail is truncated from the
          right so the file name and the symbol stay visible. */}
      {directories.length > 0 && (
        <span className="shrink truncate opacity-70" title={directories.join("/")}>
          {directories.join(" › ")} ›
        </span>
      )}

      <BreadcrumbSegment
        label={fileName}
        title={path}
        onClick={openPicker}
        canOpen={canPick}
        strings={strings}
        strong
      />

      {chain.map((node, index) => (
        <span key={`${node.selection.startLine}:${node.name}:${index}`} className="flex min-w-0 items-center">
          <ChevronRight className="size-3 shrink-0 opacity-50" aria-hidden="true" />
          <BreadcrumbSegment
            label={node.name}
            glyph={symbolGlyph(node.kind)}
            title={`${strings.goToSymbol}: ${node.name}`}
            onClick={openPicker}
            canOpen={canPick}
            strings={strings}
            // The last segment is "the function the caret is in": VS Code keeps
            // it in full contrast while the ancestors stay quiet.
            strong={index === chain.length - 1}
            onJump={() => onReveal(node.selection.startLine, node.selection.startColumn)}
          />
        </span>
      ))}

      {hint && (
        <span className="ml-2 shrink-0 truncate text-[10px] italic opacity-60" title={hint}>
          {hint}
        </span>
      )}

      {/* The outline button VS Code puts at the right end of the breadcrumb row. */}
      <button
        type="button"
        onClick={openPicker}
        disabled={!canPick}
        className="ml-auto shrink-0 rounded p-0.5 hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
        aria-label={strings.outlineToggle}
        title={strings.outlineToggle}
        aria-expanded={open}
      >
        <ListTree className="size-3" aria-hidden="true" />
      </button>

      {open && (
        <SymbolPicker
          symbols={symbols}
          activeLine={activeLine}
          onPick={(node) => onReveal(node.selection.startLine, node.selection.startColumn)}
          onClose={() => setOpen(false)}
          strings={strings}
          title={`${strings.goToSymbol} · ${fileName}`}
        />
      )}
    </div>
  );
}

/**
 * One clickable segment. A segment that opens a list gets a chevron, the way
 * VS Code marks its breadcrumb dropdowns; double-click still jumps to the
 * declaration, which is the habit people bring from other editors.
 */
function BreadcrumbSegment({
  label,
  glyph,
  title,
  onClick,
  canOpen,
  strings,
  strong = false,
  onJump,
}: {
  label: string;
  glyph?: string;
  title: string;
  onClick: () => void;
  canOpen: boolean;
  strings: ExplorerStrings;
  strong?: boolean;
  onJump?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onJump}
      disabled={!canOpen}
      className={[
        "group flex min-w-0 items-center gap-1 rounded px-1 py-0.5",
        canOpen ? "hover:bg-accent" : "cursor-default",
        strong ? "text-foreground" : "",
      ].join(" ")}
      title={canOpen ? `${title} — ${strings.breadcrumbPicker}` : title}
      aria-haspopup={canOpen ? "listbox" : undefined}
    >
      {glyph && (
        <span className="shrink-0 text-[9px] uppercase tracking-wide opacity-60" aria-hidden="true">
          {glyph}
        </span>
      )}
      <span className={`truncate ${strong ? "font-medium" : ""}`}>{label}</span>
      {canOpen && (
        <ChevronDown
          className="size-3 shrink-0 opacity-0 group-hover:opacity-70"
          aria-hidden="true"
        />
      )}
    </button>
  );
}

/**
 * Close on any pointer press outside the row.
 *
 * The picker is not a portal, so it is inside the row element; a press on it is
 * a press inside and does not dismiss. `mousedown` rather than `click` because
 * the editor behind the row steals focus on mousedown and would otherwise leave
 * the panel open over an editor that no longer has the caret.
 */
function useDismissOnOutsideClick(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  close: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, ref, close]);
}

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronRight, Search } from "@multica/ui/icons";
import { flattenSymbolsWithDepth, symbolGlyph, type OutlineNode } from "./document-symbols";
import type { ExplorerStrings } from "./strings";

/**
 * The symbol picker that hangs under a breadcrumb segment.
 *
 * This is the part of VS Code's breadcrumbs that actually earns its keep: the
 * trail tells you where the caret is, and the picker attached to it is a
 * *filterable outline* of the same document — `Ctrl+Shift+O` and the chevron at
 * the end of the breadcrumb row open the same thing there.
 *
 * It is a plain absolutely-positioned panel rather than a portal popover: it has
 * to line up with a 24 px row inside the editor pane, and it must not close when
 * the click that opened it lands on the row itself.
 *
 * Keyboard: ↑/↓ move, Enter jumps, Esc closes — the three keys the VS Code
 * picker answers to, and the reason the input is focused on open.
 */
export function SymbolPicker({
  symbols,
  activeLine,
  onPick,
  onClose,
  strings,
  title,
}: {
  symbols: OutlineNode[];
  /** 0-based caret line, so the row being read starts highlighted. */
  activeLine: number | null;
  onPick: (node: OutlineNode) => void;
  onClose: () => void;
  strings: ExplorerStrings;
  title?: string;
}) {
  const rows = useMemo(() => flattenSymbolsWithDepth(symbols), [symbols]);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter(
      ({ node }) =>
        node.name.toLowerCase().includes(term) || node.detail.toLowerCase().includes(term),
    );
  }, [rows, query]);

  /** Row index of the symbol the caret is in, used as the initial selection. */
  const currentIndex = useMemo(() => {
    if (activeLine === null) return 0;
    const index = filtered.findIndex(
      ({ node }) => node.range.startLine <= activeLine && node.range.endLine >= activeLine,
    );
    return index >= 0 ? index : 0;
  }, [filtered, activeLine]);

  const [highlight, setHighlight] = useState(currentIndex);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // A new query re-answers "where am I in this list", rather than leaving the
  // highlight on a row number that now means a different symbol.
  useEffect(() => {
    setHighlight(currentIndex);
  }, [query, currentIndex]);

  // Keep the highlighted row visible while arrowing through a long outline.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-symbol-index="${highlight}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [highlight]);

  const pick = (index: number) => {
    const row = filtered[index];
    if (!row) return;
    onPick(row.node);
    onClose();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((value) => Math.min(filtered.length - 1, value + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((value) => Math.max(0, value - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(highlight);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="absolute top-full left-0 z-50 mt-1 flex max-h-[60vh] w-[460px] max-w-[calc(100vw-120px)] flex-col overflow-hidden rounded-md border border-border bg-surface-raised text-[12px] shadow-[var(--menu-shadow)]"
      data-symbol-picker=""
      role="dialog"
      aria-label={title ?? strings.goToSymbol}
      onKeyDown={onKeyDown}
      // The picker is opened from a button in the row above; a click inside it
      // must not travel to the row's own handlers.
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2 py-1.5 text-[11px] text-muted-foreground">
        <span className="truncate">{title ?? strings.goToSymbol}</span>
        <span className="ml-auto tabular-nums opacity-60">{filtered.length}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2">
        <Search className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={strings.symbolFilterPlaceholder}
          className="h-7 min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground/70"
          aria-label={strings.symbolFilterPlaceholder}
        />
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-auto py-1" role="listbox">
        {filtered.length === 0 && (
          <p className="px-3 py-2 text-muted-foreground">{strings.filterNoMatch}</p>
        )}
        {filtered.map(({ node, depth }, index) => {
          const active =
            activeLine !== null && node.range.startLine <= activeLine && node.range.endLine >= activeLine;
          return (
            <button
              key={`${node.selection.startLine}:${node.selection.startColumn}:${node.name}`}
              type="button"
              role="option"
              aria-selected={index === highlight}
              data-symbol-index={index}
              onClick={() => pick(index)}
              onMouseEnter={() => setHighlight(index)}
              className={[
                "flex w-full items-center gap-1.5 py-[3px] pr-2 text-left",
                index === highlight ? "bg-accent" : "hover:bg-accent/50",
                active && index !== highlight ? "text-foreground" : "",
              ].join(" ")}
              style={{ paddingLeft: 8 + depth * 12 }}
              title={node.detail ? `${node.name}  ${node.detail}` : node.name}
            >
              <span
                className="w-6 shrink-0 text-[9px] uppercase tracking-wide opacity-50"
                aria-hidden="true"
              >
                {symbolGlyph(node.kind)}
              </span>
              <span className={`min-w-0 flex-1 truncate ${active ? "font-medium" : ""}`}>
                {node.name}
              </span>
              {node.detail && (
                <span className="max-w-[45%] shrink-0 truncate text-[10px] text-muted-foreground/70">
                  {node.detail}
                </span>
              )}
              {index === highlight && (
                <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

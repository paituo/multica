import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronRight, X } from "@multica/ui/icons";
import type { ExplorerStrings } from "./strings";

/**
 * "Find all references" results, as a floating panel under the editor header.
 *
 * VS Code opens a *peek widget* here — a list on the left, an embedded editor on
 * the right. This window is read-only and already has a place to put a file, so
 * the list alone is the useful half: every row is a `path:line` that opens its
 * location in a tab (the standard library and modules included, through the
 * external channel).
 *
 * The panel is deliberately not a portal: it lines up with the breadcrumb row,
 * and a click inside it must not reach the editor behind.
 */
export type ReferenceItem = { absolutePath: string; line: number; column: number };

export function ReferencesPicker({
  items,
  loading,
  onPick,
  onClose,
  strings,
}: {
  items: ReferenceItem[];
  loading: boolean;
  onPick: (item: ReferenceItem) => void;
  onClose: () => void;
  strings: ExplorerStrings;
}) {
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const rows = useMemo(
    () =>
      items.map((item) => {
        const segments = item.absolutePath.split(/[\\/]/).filter(Boolean);
        return {
          item,
          name: segments.at(-1) ?? item.absolutePath,
          directory: segments.slice(0, -1).join("/"),
        };
      }),
    [items],
  );

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-reference-index="${highlight}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [highlight]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((value) => Math.min(rows.length - 1, value + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((value) => Math.max(0, value - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[highlight];
      if (row) onPick(row.item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="absolute top-[56px] left-2 z-50 flex max-h-[55%] w-[min(560px,calc(100%-16px))] flex-col overflow-hidden rounded-md border border-border bg-surface-raised text-[12px] shadow-[var(--menu-shadow)]"
      data-references-picker=""
      role="dialog"
      aria-label={strings.findAllReferences}
      onKeyDown={onKeyDown}
      // Focusable so the arrow keys work without a click; the editor keeps its
      // selection and the list is a transient overlay, as in VS Code's peek.
      tabIndex={-1}
      ref={panelRef}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2 py-1.5 text-[11px] text-muted-foreground">
        <span className="truncate">{strings.findAllReferences}</span>
        <span className="tabular-nums opacity-60">{loading ? "…" : items.length}</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded p-0.5 hover:bg-accent"
          aria-label={strings.close}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-auto py-1" role="listbox">
        {loading && <p className="px-3 py-2 text-muted-foreground">{strings.loading}</p>}
        {!loading && rows.length === 0 && (
          <p className="px-3 py-2 text-muted-foreground">{strings.noReferences}</p>
        )}
        {rows.map(({ item, name, directory }, index) => (
          <button
            key={`${item.absolutePath}:${item.line}:${item.column}`}
            type="button"
            role="option"
            aria-selected={index === highlight}
            data-reference-index={index}
            onClick={() => onPick(item)}
            onMouseEnter={() => setHighlight(index)}
            className={[
              "flex w-full items-center gap-1.5 py-[3px] pr-2 text-left",
              index === highlight ? "bg-accent" : "hover:bg-accent/50",
            ].join(" ")}
            style={{ paddingLeft: 8 }}
            title={`${item.absolutePath}:${item.line}`}
          >
            <span className="min-w-0 shrink truncate font-medium text-foreground">{name}</span>
            <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground/70">
              {directory}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">:{item.line}</span>
            {index === highlight && (
              <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

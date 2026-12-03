import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, X } from "@multica/ui/icons";
import type { OutlineNode } from "./document-symbols";
import { symbolGlyph } from "./document-symbols";
import type { ExplorerStrings } from "./strings";
import type { OutlineState } from "./use-document-symbols";

/**
 * The outline rail: every symbol in the open file, clickable.
 *
 * Deliberately a rail and not a popover — reading a 900-line Go file is the case
 * this exists for, and a popover closes on the first click, which is exactly
 * when the reader wants the list to still be there.
 *
 * Rows are keyed by declaration position, not by name: recursive functions and
 * duplicate method names on different receivers are both normal in Go, and a
 * name-keyed list would collapse them into one row.
 */
export function OutlinePanel({
  state,
  activeLine,
  onReveal,
  onClose,
  strings,
}: {
  state: OutlineState;
  /** 0-based caret line, for highlighting the symbol being read. */
  activeLine: number | null;
  onReveal: (line: number, column: number) => void;
  onClose: () => void;
  strings: ExplorerStrings;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const total = useMemo(() => flattenCount(state.symbols), [state.symbols]);

  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <aside
      className="flex w-[220px] shrink-0 flex-col border-l border-border/60 bg-muted/20"
      aria-label={strings.outline}
      data-outline=""
    >
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2 text-[11px] font-medium text-muted-foreground">
        <span className="truncate">{strings.outline}</span>
        {state.status === "ready" && <span className="tabular-nums opacity-60">{total}</span>}
        {state.status === "ready" && state.message && (
          // Says the tree came from a text scan rather than a language server —
          // right-click for the reason, per this window's habit of never
          // presenting a guess as a fact.
          <span
            className="rounded bg-muted px-1 text-[9px] uppercase tracking-wide opacity-70"
            title={state.message}
          >
            scan
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded p-0.5 hover:bg-accent"
          aria-label={strings.closeOutline}
          title={strings.closeOutline}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1 text-[11px]">
        {state.status === "loading" && (
          <p className="px-3 py-2 text-muted-foreground">{strings.outlineLoading}</p>
        )}
        {(state.status === "empty" || state.status === "idle") && (
          <p className="px-3 py-2 text-muted-foreground">{strings.outlineEmpty}</p>
        )}
        {state.status === "failed" && (
          <p className="px-3 py-2 text-muted-foreground" title={state.message ?? undefined}>
            {strings.outlineUnavailable}
          </p>
        )}
        {state.symbols.length > 0 && (
          <ul role="tree">
            {state.symbols.map((node) => (
              <OutlineRow
                key={rowKey(node)}
                node={node}
                depth={0}
                collapsed={collapsed}
                onToggle={toggle}
                activeLine={activeLine}
                onReveal={onReveal}
              />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function OutlineRow({
  node,
  depth,
  collapsed,
  onToggle,
  activeLine,
  onReveal,
}: {
  node: OutlineNode;
  depth: number;
  collapsed: Set<string>;
  onToggle: (key: string) => void;
  activeLine: number | null;
  onReveal: (line: number, column: number) => void;
}) {
  const key = rowKey(node);
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(key);
  const active =
    activeLine !== null && node.range.startLine <= activeLine && node.range.endLine >= activeLine;

  return (
    <li role="treeitem" aria-expanded={hasChildren ? !isCollapsed : undefined}>
      <div
        className={`group flex items-center gap-0.5 pr-1 ${active ? "bg-accent/60" : "hover:bg-accent/40"}`}
        style={{ paddingLeft: 4 + depth * 12 }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => onToggle(key)}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent"
            aria-label={isCollapsed ? "Expand" : "Collapse"}
          >
            {isCollapsed ? (
              <ChevronRight className="size-3" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="w-4 shrink-0" aria-hidden="true" />
        )}
        <button
          type="button"
          onClick={() => onReveal(node.selection.startLine, node.selection.startColumn)}
          className="flex min-w-0 flex-1 items-center gap-1 rounded py-0.5 pr-1 text-left"
          title={node.detail ? `${node.name}  ${node.detail}` : node.name}
        >
          <span className="shrink-0 text-[9px] uppercase tracking-wide opacity-50" aria-hidden="true">
            {symbolGlyph(node.kind)}
          </span>
          <span className={`truncate ${active ? "text-foreground" : ""}`}>{node.name}</span>
        </button>
      </div>
      {hasChildren && !isCollapsed && (
        <ul role="group">
          {node.children.map((child) => (
            <OutlineRow
              key={rowKey(child)}
              node={child}
              depth={depth + 1}
              collapsed={collapsed}
              onToggle={onToggle}
              activeLine={activeLine}
              onReveal={onReveal}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function rowKey(node: OutlineNode): string {
  return `${node.range.startLine}:${node.selection.startColumn}:${node.name}`;
}

function flattenCount(nodes: OutlineNode[]): number {
  return nodes.reduce((total, node) => total + 1 + flattenCount(node.children), 0);
}

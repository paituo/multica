import { ChevronRight } from "@multica/ui/icons";
import type { OutlineNode } from "./document-symbols";
import { symbolGlyph } from "./document-symbols";
import type { ExplorerStrings } from "./strings";

/**
 * The trail above the editor: where this file sits, and which symbol the caret
 * is inside.
 *
 * VS Code splits that into two rows (tabs, then breadcrumbs) and puts the
 * symbol dropdown at the right end. Here the window already has a tab strip, so
 * this row carries the path and the symbol chain only — the chain is exactly
 * what makes a long Go file navigable without scrolling up to find the enclosing
 * `func`.
 *
 * A symbol segment is a button that jumps to its declaration. Path segments are
 * not: the explorer has no "open folder" surface to hand them to, and a segment
 * that looks clickable but does nothing is the bug this whole round is about.
 */
export function Breadcrumbs({
  path,
  chain,
  onReveal,
  strings,
  hint,
}: {
  path: string;
  /** Outermost first; empty when the caret is outside any symbol. */
  chain: OutlineNode[];
  onReveal: (line: number, column: number) => void;
  strings: ExplorerStrings;
  /** Trailing status text, e.g. why the symbol chain is missing. */
  hint?: string | null;
}) {
  // Both separators: an external file's path is Windows-style on Windows.
  const segments = path.split(/[\\/]/).filter(Boolean);
  const fileName = segments.at(-1) ?? path;
  const directories = segments.slice(0, -1);

  return (
    <div
      className="flex h-6 shrink-0 items-center gap-0.5 overflow-hidden border-b border-border/40 px-2 text-[11px] text-muted-foreground"
      data-breadcrumbs=""
    >
      {/* Directories are context, not targets — the whole trail is truncated
          from the right so the file name and the symbol stay visible. */}
      {directories.length > 0 && (
        <span className="shrink truncate opacity-70" title={directories.join("/")}>
          {directories.join(" › ")} ›
        </span>
      )}
      <span className="shrink-0 text-foreground/80" title={path}>
        {fileName}
      </span>
      {chain.map((node, index) => (
        <span key={`${node.selection.startLine}:${node.name}:${index}`} className="flex min-w-0 items-center">
          <ChevronRight className="size-3 shrink-0 opacity-50" aria-hidden="true" />
          <button
            type="button"
            onClick={() => onReveal(node.selection.startLine, node.selection.startColumn)}
            className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-accent"
            title={`${strings.goToSymbol}: ${node.name}`}
          >
            <span className="shrink-0 text-[9px] uppercase tracking-wide opacity-60" aria-hidden="true">
              {symbolGlyph(node.kind)}
            </span>
            <span className="truncate">{node.name}</span>
          </button>
        </span>
      ))}
      {hint && (
        <span className="ml-auto shrink-0 pl-2 text-[10px] italic opacity-60" title={hint}>
          {hint}
        </span>
      )}
    </div>
  );
}

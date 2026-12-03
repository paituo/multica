/**
 * The outline model for a document, built from `textDocument/documentSymbol`.
 *
 * LSP answers that request in one of two shapes and servers pick freely:
 * hierarchical `DocumentSymbol` (with `children` and `selectionRange`) or the
 * older flat `SymbolInformation` (with a `location` and a `containerName`). gopls
 * sends the hierarchical form for Go, but a flat answer must not blank the
 * outline, so both are folded into one tree here.
 *
 * Everything in this file is pure: the request itself lives in
 * `use-document-symbols.ts`, and the tree is what the breadcrumbs and the
 * outline rail both read.
 */

/** LSP `SymbolKind`. Values are part of the protocol, not a local enum. */
export const SymbolKind = {
  File: 1,
  Module: 2,
  Namespace: 3,
  Package: 4,
  Class: 5,
  Method: 6,
  Property: 7,
  Field: 8,
  Constructor: 9,
  Enum: 10,
  Interface: 11,
  Function: 12,
  Variable: 13,
  Constant: 14,
  String: 15,
  Number: 16,
  Boolean: 17,
  Array: 18,
  Object: 19,
  Key: 20,
  Null: 21,
  EnumMember: 22,
  Struct: 23,
  Event: 24,
  Operator: 25,
  TypeParameter: 26,
} as const;

export type OutlineRange = {
  /** 0-based, LSP convention. Converted at the edge, never in the tree. */
  startLine: number;
  startColumn: number;
  endLine: number;
};

export type OutlineNode = {
  name: string;
  /** gopls puts the receiver or signature here; often empty. */
  detail: string;
  kind: number;
  /** Whole declaration, used to decide "the caret is inside this symbol". */
  range: OutlineRange;
  /** The name itself, which is where a click should land. */
  selection: OutlineRange;
  children: OutlineNode[];
};

/** Monogram shown in front of a symbol, in the outline and the breadcrumbs. */
export function symbolGlyph(kind: number): string {
  switch (kind) {
    case SymbolKind.Package:
    case SymbolKind.Module:
    case SymbolKind.Namespace:
      return "pkg";
    case SymbolKind.Class:
      return "C";
    case SymbolKind.Struct:
      return "S";
    case SymbolKind.Interface:
      return "I";
    case SymbolKind.Enum:
      return "E";
    case SymbolKind.EnumMember:
      return "e";
    case SymbolKind.Method:
      return "M";
    case SymbolKind.Constructor:
      return "c";
    case SymbolKind.Function:
      return "fn";
    case SymbolKind.Field:
      return "fld";
    case SymbolKind.Property:
      return "prop";
    case SymbolKind.Variable:
      return "var";
    case SymbolKind.Constant:
      return "const";
    case SymbolKind.TypeParameter:
      return "T";
    default:
      return "•";
  }
}

/**
 * Normalise either answer shape into one tree.
 *
 * Entries without a usable range are dropped rather than rendered at line 0 —
 * a symbol that cannot be jumped to is a dead row in the outline.
 */
export function parseDocumentSymbols(answer: unknown): OutlineNode[] {
  if (!Array.isArray(answer)) return [];
  const nodes: OutlineNode[] = [];
  for (const entry of answer) {
    const node = parseEntry(entry);
    if (node) nodes.push(node);
  }
  return nodes;
}

function parseEntry(entry: unknown): OutlineNode | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;

  // Flat `SymbolInformation`: the range hides inside `location`.
  const location = record.location as Record<string, unknown> | undefined;
  const range = readRange(record.range ?? record.selectionRange ?? location?.range);
  if (!range) return null;

  const selection = readRange(record.selectionRange) ?? range;
  const children = Array.isArray(record.children)
    ? record.children.map(parseEntry).filter((child): child is OutlineNode => child !== null)
    : [];

  const name = typeof record.name === "string" ? record.name : "";
  if (!name) return null;

  return {
    name,
    detail: typeof record.detail === "string" ? record.detail : "",
    kind: typeof record.kind === "number" ? record.kind : 0,
    range,
    selection,
    children,
  };
}

function readRange(value: unknown): OutlineRange | null {
  if (!value || typeof value !== "object") return null;
  const range = value as { start?: unknown; end?: unknown };
  const start = readPosition(range.start);
  if (!start) return null;
  const end = readPosition(range.end) ?? start;
  return { startLine: start.line, startColumn: start.character, endLine: end.line };
}

function readPosition(value: unknown): { line: number; character: number } | null {
  if (!value || typeof value !== "object") return null;
  const position = value as { line?: unknown; character?: unknown };
  if (typeof position.line !== "number") return null;
  return {
    line: position.line,
    character: typeof position.character === "number" ? position.character : 0,
  };
}

/**
 * The chain of symbols containing `line` (0-based), outermost first.
 *
 * Containment is checked **downwards first**. That order matters: gopls nests a
 * method under the type that receives it, and a method body is not inside the
 * struct declaration's range. A purely range-based walk would therefore lose
 * `Runner › Run` on every line of the method — the exact trail a Go reader
 * wants. So a child match wins over a shallower one, and the parent is added
 * because the tree says it is the parent, not because its range covers the line.
 */
export function symbolChainAt(nodes: OutlineNode[], line: number): OutlineNode[] {
  for (const node of nodes) {
    const deeper = symbolChainAt(node.children, line);
    if (deeper.length > 0) return [node, ...deeper];
  }
  // Siblings are ordered by declaration; a caret can only be inside one, but if
  // two overlap the later declaration is the one emitted closest to the caret.
  const match = nodes.filter((node) => node.range.startLine <= line && node.range.endLine >= line).at(-1);
  return match ? [match] : [];
}

/** Every node in the tree, flattened, for totals and tests. */
export function flattenSymbols(nodes: OutlineNode[]): OutlineNode[] {
  const all: OutlineNode[] = [];
  for (const node of nodes) {
    all.push(node, ...flattenSymbols(node.children));
  }
  return all;
}

/** One row of the symbol picker: the node plus how deep it sits. */
export type FlatSymbol = { node: OutlineNode; depth: number };

/**
 * Pre-order flattening with depth, which is what a picker needs: VS Code's
 * "Go to Symbol in Editor" shows a flat, indented list of the whole outline in
 * document order, so a nested method stays visually under its type.
 */
export function flattenSymbolsWithDepth(nodes: OutlineNode[], depth = 0): FlatSymbol[] {
  const rows: FlatSymbol[] = [];
  for (const node of nodes) {
    rows.push({ node, depth });
    rows.push(...flattenSymbolsWithDepth(node.children, depth + 1));
  }
  return rows;
}

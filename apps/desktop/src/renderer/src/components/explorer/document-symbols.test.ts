import { describe, expect, it } from "vitest";
import { SymbolKind, flattenSymbols, parseDocumentSymbols, symbolChainAt, symbolGlyph } from "./document-symbols";

/**
 * Folding an LSP `documentSymbol` answer into the tree the outline and the
 * breadcrumbs render.
 *
 * The payloads below are trimmed copies of what gopls actually answers for a Go
 * file (hierarchical) and what older or non-Go servers answer (flat).
 */

const hierarchical = [
  {
    name: "Runner",
    kind: SymbolKind.Struct,
    detail: "struct",
    range: { start: { line: 9, character: 0 }, end: { line: 14, character: 1 } },
    selectionRange: { start: { line: 9, character: 5 }, end: { line: 9, character: 11 } },
    children: [
      {
        name: "Run",
        kind: SymbolKind.Method,
        detail: "func (r *Runner) Run(ctx context.Context) error",
        range: { start: { line: 16, character: 0 }, end: { line: 24, character: 1 } },
        selectionRange: { start: { line: 16, character: 20 }, end: { line: 16, character: 23 } },
        children: [],
      },
    ],
  },
  {
    name: "New",
    kind: SymbolKind.Function,
    range: { start: { line: 26, character: 0 }, end: { line: 30, character: 1 } },
    selectionRange: { start: { line: 26, character: 5 }, end: { line: 26, character: 8 } },
    children: [],
  },
];

describe("parseDocumentSymbols", () => {
  it("keeps the hierarchy and converts positions to 0-based numbers", () => {
    const nodes = parseDocumentSymbols(hierarchical);

    expect(nodes.map((node) => node.name)).toEqual(["Runner", "New"]);
    expect(nodes[0].children.map((node) => node.name)).toEqual(["Run"]);
    expect(nodes[0].range).toEqual({ startLine: 9, startColumn: 0, endLine: 14 });
    expect(nodes[0].selection.startLine).toBe(9);
    expect(nodes[0].children[0].kind).toBe(SymbolKind.Method);
  });

  it("accepts the flat SymbolInformation shape", () => {
    const nodes = parseDocumentSymbols([
      {
        name: "Helper",
        kind: SymbolKind.Function,
        location: {
          uri: "file:///repo/helper.go",
          range: { start: { line: 3, character: 0 }, end: { line: 6, character: 1 } },
        },
      },
    ]);

    expect(nodes).toHaveLength(1);
    expect(nodes[0].range.startLine).toBe(3);
    // No `selectionRange` in this shape: the declaration start is the best
    // available target, and a null would be a row that cannot be clicked.
    expect(nodes[0].selection.startLine).toBe(3);
  });

  it("drops entries without a usable range instead of rendering line 0", () => {
    expect(parseDocumentSymbols([{ name: "Broken", kind: 12 }, null, "nope"])).toEqual([]);
  });

  it("returns an empty list for anything that is not an array", () => {
    expect(parseDocumentSymbols(null)).toEqual([]);
    expect(parseDocumentSymbols({ name: "x" })).toEqual([]);
  });
});

describe("symbolChainAt", () => {
  const nodes = parseDocumentSymbols(hierarchical);

  it("walks into the innermost symbol containing the line", () => {
    expect(symbolChainAt(nodes, 20).map((node) => node.name)).toEqual(["Runner", "Run"]);
  });

  it("stops at the last symbol whose range contains the line, including its close", () => {
    // Line 14 is the closing brace of `Runner`: still inside it.
    expect(symbolChainAt(nodes, 14).map((node) => node.name)).toEqual(["Runner"]);
  });

  it("returns an empty chain between top-level declarations", () => {
    expect(symbolChainAt(nodes, 25)).toEqual([]);
  });
});

describe("symbolGlyph", () => {
  it("labels the kinds Go files actually contain", () => {
    expect(symbolGlyph(SymbolKind.Struct)).toBe("S");
    expect(symbolGlyph(SymbolKind.Method)).toBe("M");
    expect(symbolGlyph(SymbolKind.Function)).toBe("fn");
    expect(symbolGlyph(SymbolKind.Package)).toBe("pkg");
    expect(symbolGlyph(999)).toBe("•");
  });
});

describe("flattenSymbols", () => {
  it("counts every node, children included", () => {
    expect(flattenSymbols(parseDocumentSymbols(hierarchical))).toHaveLength(3);
  });
});

import { type OutlineNode, type OutlineRange, SymbolKind } from "./document-symbols";

/**
 * An outline for languages this window has no language server for.
 *
 * Everything else in the explorer is precise; this file is deliberately not. It
 * is a line scanner that recognises the declaration keywords of the languages a
 * task checkout actually contains (TypeScript/JavaScript, Python, Go) and nests
 * them by indentation. It cannot see through multi-line signatures, template
 * strings or generated code, and it never claims to — the outline says the
 * structure came from a text scan, and the Go path prefers gopls whenever gopls
 * answers.
 *
 * The alternative was no outline at all for `.ts`, which is most of this repo.
 */

type Candidate = {
  name: string;
  kind: number;
  line: number;
  column: number;
  indent: number;
};

/** Keywords that look like a call but are control flow. */
const NOT_A_NAME = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "else",
  "do",
  "try",
  "function",
  "constructor",
]);

export function outlineFromText(language: string, text: string): OutlineNode[] {
  const lines = text.split(/\r?\n/);
  const candidates =
    language === "python"
      ? scanPython(lines)
      : language === "go"
        ? scanGo(lines)
        : scanJavaScript(lines);

  if (candidates.length === 0) return [];
  return buildTree(candidates, lines.length);
}

function scanJavaScript(lines: string[]): Candidate[] {
  const found: Candidate[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
      return;
    }
    const indent = line.length - trimmed.length;

    let match = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(
      trimmed,
    );
    if (match) return push(found, match[1], SymbolKind.Class, index, indent, line);

    match = /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (match) return push(found, match[1], SymbolKind.Interface, index, indent, line);

    match = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/.exec(trimmed);
    if (match) return push(found, match[1], SymbolKind.Struct, index, indent, line);

    match = /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (match) return push(found, match[1], SymbolKind.Enum, index, indent, line);

    match = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (match) return push(found, match[1], SymbolKind.Function, index, indent, line);

    // `const handler = async (…) => {` / `export const X = function`
    match = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b)/.exec(
      trimmed,
    );
    if (match) return push(found, match[1], SymbolKind.Function, index, indent, line);

    // A method: `name(args): Ret {`, `async name(`, `get name(`. Anonymous
    // callbacks (`describe("x", () => {`) are excluded on purpose: they are not
    // declarations, and a test file would otherwise list every `it` block.
    match = /^(?:(?:public|private|protected|static|async|readonly|override)\s+)*(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*[(<]/.exec(
      trimmed,
    );
    if (
      match &&
      !NOT_A_NAME.has(match[1]) &&
      !trimmed.includes("=>") &&
      /\{\s*$|\)\s*:\s*[^;]+$/.test(trimmed)
    ) {
      push(found, match[1], SymbolKind.Method, index, indent, line);
    }
  });
  return found;
}

function scanPython(lines: string[]): Candidate[] {
  const found: Candidate[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("#")) return;
    const indent = line.length - trimmed.length;

    let match = /^class\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (match) return push(found, match[1], SymbolKind.Class, index, indent, line);

    match = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (match) {
      const kind = indent > 0 ? SymbolKind.Method : SymbolKind.Function;
      push(found, match[1], kind, index, indent, line);
    }
  });
  return found;
}

function scanGo(lines: string[]): Candidate[] {
  const found: Candidate[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("//")) return;
    const indent = line.length - trimmed.length;
    // Only top-level declarations: a Go function body is indented, and methods
    // are declared with a receiver at column 0.
    if (indent !== 0) return;

    let match = /^func\s+(?:\(\s*\w+\s+\*?(\w+)\s*\)\s*)?([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (match) {
      const kind = match[1] ? SymbolKind.Method : SymbolKind.Function;
      push(found, match[2], kind, index, indent, line);
      return;
    }

    match = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
    if (match) {
      push(found, match[1], match[2] === "struct" ? SymbolKind.Struct : SymbolKind.Interface, index, indent, line);
      return;
    }

    match = /^type\s+([A-Za-z_]\w*)\s/.exec(trimmed);
    if (match) push(found, match[1], SymbolKind.Struct, index, indent, line);
  });
  return found;
}

function push(
  found: Candidate[],
  name: string,
  kind: number,
  line: number,
  indent: number,
  source: string,
): void {
  const column = source.indexOf(name);
  found.push({ name, kind, line, column: column >= 0 ? column : indent, indent });
}

/**
 * Nest by indentation and give every node an end line.
 *
 * A declaration owns everything until the next declaration at the same or a
 * shallower indent, which is how both brace languages (when formatted) and
 * Python actually read. The last node at each level ends at the last non-blank
 * line of the file.
 */
function buildTree(candidates: Candidate[], lineCount: number): OutlineNode[] {
  const roots: OutlineNode[] = [];
  /** Open declarations, outermost first, with the indent that owns them. */
  const stack: Array<{ node: OutlineNode; indent: number }> = [];

  for (const candidate of candidates) {
    while (stack.length > 0 && stack[stack.length - 1].indent >= candidate.indent) {
      stack.pop();
    }
    const node: OutlineNode = {
      name: candidate.name,
      detail: "",
      kind: candidate.kind,
      range: range(candidate.line, candidate.line, candidate.column),
      selection: range(candidate.line, candidate.line, candidate.column),
      children: [],
    };
    if (stack.length > 0) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
    stack.push({ node, indent: candidate.indent });
  }

  const lastLine = Math.max(0, lineCount - 1);
  /** `endExclusive` is the line where the next sibling starts. */
  const close = (nodes: OutlineNode[], endExclusive: number): number => {
    let next = endExclusive;
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = nodes[index];
      // Children end where their parent ends, so they get the same bound.
      close(node.children, next);
      const end = Math.max(node.range.startLine, next - 1);
      node.range = range(node.range.startLine, end, node.range.startColumn);
      next = node.range.startLine;
    }
    return next;
  };
  close(roots, lastLine + 1);
  return roots;
}

function range(startLine: number, endLine: number, startColumn: number): OutlineRange {
  return { startLine, startColumn, endLine: Math.max(startLine, endLine) };
}

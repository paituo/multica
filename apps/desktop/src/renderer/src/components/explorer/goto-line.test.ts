import { describe, expect, it } from "vitest";
import { parseGotoLine } from "./goto-line";

describe("parseGotoLine", () => {
  it("reads a bare line number, column 1", () => {
    expect(parseGotoLine("42", 200)).toEqual({ line: 42, column: 1 });
  });

  it("reads line:column, which VS Code's widget also accepts", () => {
    expect(parseGotoLine("42:7", 200)).toEqual({ line: 42, column: 7 });
    // Spaces around the colon are the reader's, not a syntax error.
    expect(parseGotoLine(" 42 : 7 ", 200)).toEqual({ line: 42, column: 7 });
  });

  it("clamps the line to the document", () => {
    // Typing one digit too many is the common case; landing on the last line
    // beats leaving the reader where they were with no explanation.
    expect(parseGotoLine("9999", 200)).toEqual({ line: 200, column: 1 });
    expect(parseGotoLine("9999", 0)).toEqual({ line: 1, column: 1 });
  });

  it("rejects everything that is not a position", () => {
    expect(parseGotoLine("", 200)).toBeNull();
    expect(parseGotoLine("   ", 200)).toBeNull();
    expect(parseGotoLine("main", 200)).toBeNull();
    expect(parseGotoLine("0", 200)).toBeNull();
    expect(parseGotoLine("-3", 200)).toBeNull();
    expect(parseGotoLine("12:", 200)).toBeNull();
    expect(parseGotoLine("1:0", 200)).toBeNull();
    expect(parseGotoLine("1:2:3", 200)).toBeNull();
  });

  it("does not clamp the column, which Monaco resolves itself", () => {
    expect(parseGotoLine("3:900", 10)).toEqual({ line: 3, column: 900 });
  });
});

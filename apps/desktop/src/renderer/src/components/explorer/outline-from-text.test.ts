import { describe, expect, it } from "vitest";
import { SymbolKind } from "./document-symbols";
import { outlineFromText } from "./outline-from-text";

/**
 * The text-scan outline. These tests pin what the scanner is *for* — top-level
 * declarations nested by indentation — and what it must not do: list call sites
 * or anonymous callbacks as if they were declarations.
 */

const TS = `import { x } from "./x";

export interface RunnerOptions {
  retries: number;
}

export class Runner {
  private readonly name: string;

  async run(task: string): Promise<void> {
    if (!task) {
      return;
    }
    await this.dispatch(task);
  }
}

export function create(options: RunnerOptions): Runner {
  return new Runner(options);
}

export const helper = async (value: number): Promise<number> => value * 2;

describe("suite", () => {
  it("works", () => {
    expect(1).toBe(1);
  });
});
`;

describe("outlineFromText — TypeScript", () => {
  const symbols = outlineFromText("typescript", TS);

  it("lists top-level declarations in source order, without the anonymous callback", () => {
    // `describe("suite", () => {` is a call with a callback, not a declaration;
    // listing it would flood every test file with `it` blocks.
    expect(symbols.map((node) => node.name)).toEqual([
      "RunnerOptions",
      "Runner",
      "create",
      "helper",
    ]);
  });

  it("nests a class method under its class", () => {
    const runner = symbols.find((node) => node.name === "Runner");
    expect(runner?.children.map((node) => node.name)).toEqual(["run"]);
    expect(runner?.children[0].kind).toBe(SymbolKind.Method);
  });

  it("does not list call sites or control flow as symbols", () => {
    const names = symbols.flatMap((node) => [node.name, ...node.children.map((child) => child.name)]);
    for (const noise of ["if", "expect", "toBe", "return", "dispatch"]) {
      expect(names).not.toContain(noise);
    }
  });

  it("gives each declaration a range that covers its body", () => {
    const runner = symbols.find((node) => node.name === "Runner");
    const method = runner?.children[0];
    expect(runner?.range.startLine).toBe(6);
    // The class owns everything up to the next top-level declaration (`create`).
    expect(runner?.range.endLine).toBe(16);
    expect(method?.range.startLine).toBe(9);
    expect(method?.range.endLine).toBeLessThanOrEqual(runner?.range.endLine ?? -1);
  });
});

describe("outlineFromText — other languages", () => {
  it("reads Python classes and functions by indent", () => {
    const symbols = outlineFromText(
      "python",
      ["class Client:", "    def send(self, msg):", "        pass", "", "def main():", "    pass"].join("\n"),
    );
    expect(symbols.map((node) => node.name)).toEqual(["Client", "main"]);
    expect(symbols[0].children.map((node) => node.name)).toEqual(["send"]);
    expect(symbols[0].children[0].kind).toBe(SymbolKind.Method);
    expect(symbols[1].kind).toBe(SymbolKind.Function);
  });

  it("reads Go declarations without going inside function bodies", () => {
    const symbols = outlineFromText(
      "go",
      [
        "package main",
        "",
        "type Config struct {",
        "  Name string",
        "}",
        "",
        "func Load(p string) (*Config, error) {",
        "  return nil, nil",
        "}",
        "",
        "func (c *Config) Validate() error {",
        "  return nil",
        "}",
      ].join("\n"),
    );
    expect(symbols.map((node) => node.name)).toEqual(["Config", "Load", "Validate"]);
    expect(symbols[0].kind).toBe(SymbolKind.Struct);
    expect(symbols[2].kind).toBe(SymbolKind.Method);
  });

  it("returns nothing for a language it does not scan", () => {
    expect(outlineFromText("plaintext", "line\nline")).toEqual([]);
  });
});

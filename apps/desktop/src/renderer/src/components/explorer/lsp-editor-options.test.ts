import { describe, expect, it } from "vitest";
import { lspEditorOptions } from "./lsp-editor-options";

describe("lspEditorOptions", () => {
  it("asks Monaco to draw inlay hints only while a server is attached", () => {
    // The providers come from the language client; the *drawing* is opt-in.
    // Leaving this off made gopls' `:=` type hints unreachable — the feature
    // existed and produced nothing.
    expect(lspEditorOptions(true).inlayHints).toEqual({ enabled: "on" });
    expect(lspEditorOptions(false).inlayHints).toEqual({ enabled: "off" });
  });

  it("keeps hover on for both, with VS Code's 300 ms delay", () => {
    // Hover has no provider in a plain text file, so nothing happens there;
    // turning it off for non-Go files would also break any provider another
    // path adds later.
    expect(lspEditorOptions(true).hover).toEqual({ enabled: "on", delay: 300 });
    expect(lspEditorOptions(false).hover).toEqual({ enabled: "on", delay: 300 });
  });
});

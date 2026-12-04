import type { monaco } from "./monaco-setup";

/**
 * The editor options that only make sense while a language server is attached.
 *
 * Both switches are *rendering* gates, not features: the language client
 * registers inlay-hint and hover providers as soon as gopls says it supports
 * them, but Monaco draws inlay hints only when the editor asks for them. The
 * option was hard-coded to `"off"` with the comment "off while no language
 * service answers" — which stopped being true the moment `lsp-client.ts`
 * started attaching one.
 *
 * Kept out of `file-viewer.tsx` so the rule can be asserted without an editor:
 * a Go tab gets hints, every other tab does not.
 */
export function lspEditorOptions(ready: boolean): monaco.editor.IEditorOptions {
  return {
    inlayHints: { enabled: ready ? "on" : "off" },
    // Hover stays on in both cases: a file with no provider shows nothing
    // anyway, and turning it off would silence any provider added later.
    // `enabled` is a string in this API, not a boolean.
    hover: { enabled: "on", delay: 300 },
  };
}

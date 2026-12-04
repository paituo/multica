import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // A portable build must announce itself in the binary, not to whoever
    // launched it: `MULTICA_PORTABLE_BUILD=1` is baked in here and read as the
    // `__MULTICA_PORTABLE__` constant in src/main. That is what keeps the
    // preview build on its own userData + single-instance lock (and away from
    // its updater) even when someone double-clicks Multica.exe directly.
    define: {
      __MULTICA_PORTABLE__: JSON.stringify(
        process.env.MULTICA_PORTABLE_BUILD === "1",
      ),
    },
  },
  preload: {
    // `@electron-toolkit/preload` must be bundled INTO the preload script:
    // the renderer windows run with `sandbox: true`, and a sandboxed preload's
    // `require` can only load `electron` plus a couple of node builtins — an
    // externalized `require("@electron-toolkit/preload")` would throw and
    // every contextBridge API would vanish. electron-vite emits preload as a
    // single CJS bundle, which is exactly what the sandbox requires.
    plugins: [externalizeDepsPlugin({ exclude: ["@electron-toolkit/preload"] })],
  },
  renderer: {
    server: {
      // Allow parallel worktrees to run `pnpm dev:desktop` side-by-side
      // (e.g. Multica Canary alongside a primary checkout) by overriding
      // the renderer port via env. Falls back to 5173 for the common case.
      port: Number(process.env.DESKTOP_RENDERER_PORT) || 5173,
      strictPort: true,
    },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: [
        { find: "@", replacement: resolve("src/renderer/src") },
        // `langium` (a mermaid dependency, used by the app's Markdown renderer)
        // imports `vscode-jsonrpc/lib/common/*`. That path only resolved while
        // vscode-jsonrpc was 8.x, which had no `exports` map; the language
        // client hoists 10.x to the root, whose map rejects the deep path. Map
        // it straight at the file so mermaid keeps building.
        {
          find: /^vscode-jsonrpc\/lib\/common\/(.+)$/,
          replacement: resolve("../../node_modules/vscode-jsonrpc/lib/common/$1"),
        },
      ],
      dedupe: ["react", "react-dom", "@tanstack/react-query"],
    },
    /**
     * The whole Monaco / VS Code stack has to live in ONE module graph.
     *
     * `monaco-editor` is an alias for `@codingame/monaco-vscode-editor-api`,
     * which reaches back into `@codingame/monaco-vscode-api`'s
     * `vscode/src/vs/**` sources for the editor kernel. Pre-bundling splits
     * that: the override packages and `monaco-languageclient` end up in
     * `node_modules/.vite/deps/*`, while every deep `vscode/src/vs/**`
     * specifier is served straight from disk. The two graphs each get their
     * own copy of `standaloneServices.js` and its service registry, so the
     * overrides registered by `initialize()` land on one instance while
     * `monaco.editor.create()` reads the other — which is still holding the
     * placeholder `MarkdownRendererService` from `missing-services.js` and
     * throws "Unsupported: MarkdownRendererService.setDefaultCodeBlockRenderer
     * is not supported" on the first file that is opened.
     *
     * Listing `monaco-editor` here moves it onto the pre-bundled side, where
     * the API singleton is shared with the overrides and the language client.
     */
    optimizeDeps: {
      // The worker is imported with a `?worker` query, which the scanner skips,
      // so only the editor kernel itself is added to the pre-bundle.
      include: ["monaco-editor"],
    },
  },
});

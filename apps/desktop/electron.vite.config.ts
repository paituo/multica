import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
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
    // `monaco-editor` is an alias for `@codingame/monaco-vscode-editor-api`,
    // whose service graph is initialised once at runtime and cannot be
    // pre-bundled without duplicating the API singleton.
    optimizeDeps: { exclude: ["monaco-editor"] },
  },
});

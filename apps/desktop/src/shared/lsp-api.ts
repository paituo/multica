import type { ExplorerTarget } from "./explorer-api";

/**
 * Language-server plumbing for the explorer window.
 *
 * The renderer never spawns anything: it asks the main process for a session on
 * the directory it already has open, then speaks raw LSP over two IPC channels.
 * Keeping the messages opaque here is deliberate — the main process forwards
 * bytes and knows nothing about `textDocument/definition`, so adding a feature
 * never needs a main-process change.
 */

export const LSP_ATTACH_CHANNEL = "lsp:attach";
export const LSP_DETACH_CHANNEL = "lsp:detach";
export const LSP_SEND_CHANNEL = "lsp:send";
/** Main → renderer. Carries `(sessionId, message)`; one channel for every session. */
export const LSP_RECEIVE_CHANNEL = "lsp:receive";

export const LSP_LANGUAGES = ["go"] as const;
export type LspLanguage = (typeof LSP_LANGUAGES)[number];

export type LspFailureReason =
  /** No `gopls` on this machine, or it refused to start. */
  | "no-server"
  /** The directory has no `go.mod` / `go.work`; a Go server has nothing to index. */
  | "no-module"
  /** The requested target does not resolve inside the window's roots. */
  | "outside-root"
  | "not-a-directory"
  | "failed";

export type LspAttachFailure = { ok: false; reason: LspFailureReason; message?: string };

export type LspSessionInfo = {
  /**
   * Opaque handle for `send` / `detach`. Minted per attach, not per server: two
   * windows sharing one worktree share the gopls process but get separate ids,
   * so one window closing cannot silence another.
   */
  sessionId: string;
  /**
   * Absolute, symlink-resolved workspace root. The renderer needs it twice:
   * as the LSP `rootUri`, and to turn a task-relative path into the `file://`
   * URI that makes a Monaco model addressable by gopls.
   */
  root: string;
  /** The server binary that answered, for the "which gopls am I talking to" line. */
  server: string;
};

export type LspAttachResult = ({ ok: true } & LspSessionInfo) | LspAttachFailure;

/** One LSP message as it crosses IPC. Shape is JSON-RPC; not interpreted here. */
export type LspMessage = Record<string, unknown>;

export type LspAttachRequest = {
  target: ExplorerTarget;
  /** Repository id from the sidebar grouping; `null`/`"root"` is the target root. */
  repoId?: string | null;
  /**
   * Absolute path of the file the reader is looking at. The server's root is
   * derived from it — the nearest `go.work` / `go.mod` above the file — because
   * a task worktree is a container and its Go module lives in the checkout
   * inside it. Omitted, the root is guessed from the window directory.
   */
  filePath?: string | null;
};

/** The `desktopAPI.lsp` surface, mirrored by the preload bridge. */
export type LspApi = {
  /** Start (or join) the server for this file's module. Idempotent per window. */
  attach: (
    target: ExplorerTarget,
    repoId?: string | null,
    filePath?: string | null,
  ) => Promise<LspAttachResult>;
  /** One JSON-RPC message to the server. Silently dropped for a stale handle. */
  send: (sessionId: string, message: LspMessage) => void;
  detach: (sessionId: string) => void;
  /** Server output, tagged with the handle it belongs to. Returns an unsubscribe fn. */
  onMessage: (listener: (sessionId: string, message: LspMessage) => void) => () => void;
};

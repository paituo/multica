import type { ExplorerTarget } from "../../../../shared/explorer-api";
import type { LspFailureReason, LspMessage } from "../../../../shared/lsp-api";
import {
  Emitter,
  type Disposable,
  type Event,
  type Message,
  type MessageReader,
  type MessageWriter,
  type PartialMessageInfo,
} from "vscode-jsonrpc";
import { MonacoLanguageClient, type MonacoLanguageClientOptions } from "monaco-languageclient";
import { monaco } from "./monaco-setup";

/**
 * The renderer half of the gopls connection.
 *
 * A `LanguageClient` expects a duplex pair of `MessageReader` / `MessageWriter`
 * — in VS Code that pair is a socket or a child process's stdio; here it is the
 * four IPC calls the preload bridge exposes. Nothing in this file knows LSP
 * beyond `initialize`, so the client's own machinery (document sync, request
 * correlation, cancellation) works unmodified.
 *
 * One window holds one connection. Switching the sidebar's target
 * (`worktree` ↔ `project`) tears the old client down and attaches a new one,
 * because the two are different gopls views with different module graphs.
 */

/** The `Uri` the client options expect; same object at runtime as `monaco.Uri`. */
type ClientUri = NonNullable<
  NonNullable<MonacoLanguageClientOptions["clientOptions"]["workspaceFolder"]>
>["uri"];

/**
 * Pulls server output for one session out of the shared `lsp:receive` channel.
 *
 * Every message on the channel carries its session id, so two windows sharing a
 * gopls (one worktree, two viewers) do not cross their replies. A message for
 * another session is dropped here rather than filtered upstream.
 */
class IpcMessageReader implements MessageReader {
  readonly onError: Event<Error>;
  readonly onClose: Event<void>;
  /** Progressive delivery is not something the framing layer produces. */
  readonly onPartialMessage: Event<PartialMessageInfo>;

  private readonly errors = new Emitter<Error>();
  private readonly closes = new Emitter<void>();
  private readonly partials = new Emitter<PartialMessageInfo>();
  private unsubscribeBridge: (() => void) | null = null;

  constructor(private readonly sessionId: string) {
    this.onError = this.errors.event;
    this.onClose = this.closes.event;
    this.onPartialMessage = this.partials.event;
  }

  listen(callback: (message: Message) => void): Disposable {
    this.unsubscribeBridge = window.desktopAPI.lsp.onMessage((sessionId, message) => {
      // The IPC boundary carries the same JSON-RPC object the server wrote;
      // `vscode-jsonrpc` types it as `Message`, which is what it is.
      if (sessionId === this.sessionId) callback(message as unknown as Message);
    });
    return { dispose: () => this.dispose() };
  }

  dispose(): void {
    this.unsubscribeBridge?.();
    this.unsubscribeBridge = null;
    this.errors.dispose();
    this.closes.dispose();
    this.partials.dispose();
  }
}

class IpcMessageWriter implements MessageWriter {
  readonly onError: Event<[Error, Message | undefined, number | undefined]>;
  readonly onClose: Event<void>;

  private readonly errors = new Emitter<[Error, Message | undefined, number | undefined]>();
  private readonly closes = new Emitter<void>();

  constructor(private readonly sessionId: string) {
    this.onError = this.errors.event;
    this.onClose = this.closes.event;
  }

  write(message: Message): Promise<void> {
    window.desktopAPI.lsp.send(this.sessionId, message as unknown as LspMessage);
    return Promise.resolve();
  }

  end(): void {
    this.closes.fire();
  }

  dispose(): void {
    this.errors.dispose();
    this.closes.dispose();
  }
}

export type LspConnection = {
  client: MonacoLanguageClient;
  sessionId: string;
  /** Absolute workspace root, symlink-resolved. */
  root: string;
  /** Same root as a `file://` URI, for `documentSelector` and requests. */
  rootUri: monaco.Uri;
  dispose: () => void;
};

export type LspUnavailable = {
  state: "unavailable";
  reason: LspFailureReason;
  message?: string;
};

export type LspConnectResult = { state: "ready"; connection: LspConnection } | LspUnavailable;

let current: { key: string; connection: LspConnection } | null = null;

/** The connection in use, if any. For UI that wants to hide Go-only affordances. */
export function activeConnection(): LspConnection | null {
  return current?.connection ?? null;
}

/**
 * Attach to the server for `target`, or join the one already running.
 *
 * `key` includes the target and repository because those decide which directory
 * the server is rooted at; two tabs of the same file must not fight over a
 * client, and two different repositories must not share one.
 */
export async function connectLanguageServer(
  target: ExplorerTarget,
  repoId: string | null,
): Promise<LspConnectResult> {
  const key = `${target}\u0000${repoId ?? ""}`;
  if (current?.key === key) return { state: "ready", connection: current.connection };
  disconnectLanguageServer();

  const attached = await window.desktopAPI.lsp.attach(target, repoId);
  if (!attached.ok) {
    return { state: "unavailable", reason: attached.reason, message: attached.message };
  }

  const reader = new IpcMessageReader(attached.sessionId);
  const writer = new IpcMessageWriter(attached.sessionId);
  const rootUri = monaco.Uri.file(attached.root);

  const client = new MonacoLanguageClient({
    name: "gopls",
    clientOptions: {
      // Only Go files are synced. Sending every open text file to a Go server
      // would make it log "no packages" for each one and slow down didOpen.
      documentSelector: [{ scheme: "file", language: "go" }],
      workspaceFolder: {
        uri: rootUri as unknown as ClientUri,
        name: baseName(attached.root),
        index: 0,
      },
      /**
       * No `workspace/applyEdit` capability is advertised anywhere in these
       * options, so the server cannot ask this window to modify a file — which
       * is what keeps the explorer read-only even with a language service
       * attached.
       */
    },
    messageTransports: { reader, writer },
  });

  const connection: LspConnection = {
    client,
    sessionId: attached.sessionId,
    root: attached.root,
    rootUri,
    dispose: () => {
      void client.stop().catch(() => {});
      reader.dispose();
      writer.dispose();
      window.desktopAPI.lsp.detach(attached.sessionId);
    },
  };

  try {
    await client.start();
  } catch (error) {
    connection.dispose();
    return {
      state: "unavailable",
      reason: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  current = { key, connection };
  return { state: "ready", connection };
}

export function disconnectLanguageServer(): void {
  if (!current) return;
  const { connection } = current;
  current = null;
  connection.dispose();
}

/** The `file://` URI gopls uses for an absolute path. */
export function uriForPath(absolutePath: string): monaco.Uri {
  return monaco.Uri.file(absolutePath);
}

function baseName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LspFrameDecoder, encodeLspMessage } from "./transport";

/**
 * One `gopls` process, speaking LSP over stdio.
 *
 * This module knows about processes and framing only. It does not parse the
 * protocol, does not answer `initialize`, and never decides who wins a race:
 * the renderer's language client owns the conversation, exactly as it would
 * against a server it spawned itself. That keeps the main process free of a
 * second, subtly different LSP implementation.
 */

export type LspSession = {
  /** `realpath` of the workspace root; the registry's key. */
  key: string;
  root: string;
  /** Binary that answered `gopls version`, for diagnostics. */
  server: string;
  send: (message: unknown) => void;
  subscribe: (listener: (message: unknown) => void) => () => void;
  /** Called when the process dies on its own (crash, `kill`). */
  onExit: (listener: (code: number | null) => void) => () => void;
  dispose: () => void;
  readonly alive: boolean;
};

export type StartFailure = { ok: false; reason: "no-server" | "failed"; message: string };

/**
 * Where `gopls` may live on this machine.
 *
 * A GUI launch on Windows inherits an edited `PATH` (`explorer-ipc.ts` notes the
 * same hazard for `git`), so `gopls` from `PATH` alone is not enough: the Go
 * installer's `bin` directory is probed from `go env` as well. `MULTICA_GOPLS`
 * is the escape hatch for a version pinned somewhere else.
 */
function serverCandidates(gopath: string | null, gobin: string | null): string[] {
  const candidates: string[] = [];
  const override = process.env.MULTICA_GOPLS;
  if (override) candidates.push(override);
  candidates.push("gopls");
  if (process.platform === "win32") {
    if (gobin) candidates.push(join(gobin, "gopls.exe"));
    if (gopath) candidates.push(join(gopath, "bin", "gopls.exe"));
  } else {
    if (gobin) candidates.push(join(gobin, "gopls"));
    if (gopath) candidates.push(join(gopath, "bin", "gopls"));
  }
  return candidates;
}

let environmentCache: { gopath: string | null; gobin: string | null } | null = null;

async function goEnvironment(): Promise<{ gopath: string | null; gobin: string | null }> {
  if (environmentCache) return environmentCache;
  const read = (): Promise<{ gopath: string | null; gobin: string | null }> =>
    new Promise((resolve) => {
      execFile(
        "go",
        ["env", "GOPATH", "GOBIN"],
        { timeout: 8_000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            resolve({ gopath: null, gobin: null });
            return;
          }
          const [gopath, gobin] = stdout.split(/\r?\n/).map((line) => line.trim());
          resolve({ gopath: gopath || null, gobin: gobin || null });
        },
      );
    });
  // An explicit environment variable beats a `go` binary that may not be on
  // PATH: the same fallbacks the external-file channel uses.
  const { gopath, gobin } = await read();
  environmentCache = {
    gopath: gopath ?? process.env.GOPATH ?? null,
    gobin: gobin ?? process.env.GOBIN ?? null,
  };
  return environmentCache;
}

let cachedServer: { path: string; version: string } | null = null;

/**
 * Probe candidates in order with `gopls version`, the cheapest call that proves
 * both "this binary exists" and "it is a gopls". Cached per process: the answer
 * cannot change without a restart, and spawning a probe on every window would
 * add half a second to each one.
 */
export async function findLanguageServer(): Promise<
  { ok: true; path: string; version: string } | { ok: false }
> {
  if (cachedServer) return { ok: true, ...cachedServer };
  const { gopath, gobin } = await goEnvironment();
  for (const candidate of serverCandidates(gopath, gobin)) {
    if (candidate !== "gopls" && !existsSync(candidate)) continue;
    const version = await new Promise<string | null>((resolve) => {
      execFile(candidate, ["version"], { timeout: 8_000, windowsHide: true }, (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout.trim().split(/\r?\n/)[0] ?? "");
      });
    });
    if (version) {
      cachedServer = { path: candidate, version };
      return { ok: true, path: candidate, version };
    }
  }
  return { ok: false };
}

/**
 * Start a server on `root`.
 *
 * `GOFLAGS=-mod=readonly` is not a nicety: `gopls` will otherwise rewrite
 * `go.mod`/`go.sum` while resolving a package, and this window's contract is
 * that reading a task never changes it. The flag makes that refusal the
 * server's own behaviour, so a missing dependency shows up as a diagnostic
 * instead of a silent edit.
 */
/**
 * Wire one session's pipes.
 *
 * Split out of `startSession` for one reason: the failure mode that used to
 * take the whole main process down lives here. `stdin` is a **writable stream**,
 * so a dead server surfaces as an asynchronous `'error'` event (EPIPE,
 * `ERR_STREAM_DESTROYED`) — an exception `try { write() } catch` can never see.
 * Without a listener Node reports it as an uncaught exception and closes every
 * window. Exporting this lets a unit test destroy a stream and prove the session
 * reports itself dead instead.
 */
export function wirePipes(
  pipes: {
    stdin: NodeJS.WritableStream;
    stdout: NodeJS.ReadableStream;
    stderr: NodeJS.ReadableStream;
  },
  handlers: {
    onMessage: (message: unknown) => void;
    onLog: (chunk: Buffer) => void;
    onDead: (reason: string) => void;
  },
): void {
  const decoder = new LspFrameDecoder();
  pipes.stdout.on("data", (chunk: Buffer) => {
    for (const message of decoder.push(chunk)) handlers.onMessage(message);
  });
  // `gopls` writes logs to stderr, not protocol frames. Draining it is
  // mandatory: an unread pipe fills and blocks the server mid-request.
  pipes.stderr.on("data", (chunk: Buffer) => handlers.onLog(chunk));
  pipes.stdin.on("error", (error: Error) => handlers.onDead(`stdin error: ${describe(error)}`));
}

export async function startSession(root: string, key: string): Promise<LspSession | StartFailure> {
  const server = await findLanguageServer();
  if (!server.ok) return { ok: false, reason: "no-server", message: "gopls not found" };

  const env: NodeJS.ProcessEnv = { ...process.env, GOFLAGS: mergeGoFlags(process.env.GOFLAGS) };

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(server.path, ["-mode=stdio"], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    return { ok: false, reason: "failed", message: describe(error) };
  }

  const listeners = new Set<(message: unknown) => void>();
  const exitListeners = new Set<(code: number | null) => void>();
  let alive = true;

  const emit = (message: unknown) => {
    for (const listener of listeners) {
      try {
        listener(message);
      } catch {
        // A listener throwing must not take the pipe down for the others.
      }
    }
  };

  const finish = (code: number | null) => {
    if (!alive) return;
    alive = false;
    for (const listener of exitListeners) {
      try {
        listener(code);
      } catch {
        // Same reasoning as above.
      }
    }
  };

  wirePipes(child, {
    onMessage: emit,
    onLog: serverLog,
    onDead: (reason) => {
      serverLog(Buffer.from(`${reason}\n`));
      finish(null);
    },
  });
  child.on("error", (error) => {
    serverLog(Buffer.from(`spawn error: ${describe(error)}\n`));
    finish(null);
  });
  child.on("exit", (code) => finish(code));

  return {
    key,
    root,
    server: server.version,
    send(message) {
      if (!alive) return;
      try {
        // The callback covers a write that was accepted and then failed; the
        // `'error'` listener above covers the stream itself. Either one flips
        // `alive`, so the registry tears the session down instead of handing a
        // corpse to the next viewer.
        child.stdin.write(encodeLspMessage(message), (error) => {
          if (error) {
            serverLog(Buffer.from(`stdin write failed: ${describe(error)}\n`));
            finish(null);
          }
        });
      } catch {
        finish(null);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    dispose() {
      alive = false;
      listeners.clear();
      exitListeners.clear();
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      // `gopls` exits on stdin EOF, but a wedged process must not outlive the
      // window that asked for it.
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }, 2_000);
      timer.unref?.();
    },
    get alive() {
      return alive;
    },
  };
}

function mergeGoFlags(current: string | undefined): string {
  const flags = (current ?? "").split(/\s+/).filter(Boolean);
  if (!flags.some((flag) => flag === "-mod=readonly" || flag === "-mod=vendor")) {
    flags.push("-mod=readonly");
  }
  return flags.join(" ");
}

/**
 * `gopls` stderr in dev only. It is verbose by design (one line per request at
 * default verbosity) and would drown the terminal that `pnpm dev` already uses.
 */
function serverLog(chunk: Buffer): void {
  if (!process.env.ELECTRON_RENDERER_URL && process.env.NODE_ENV !== "development") return;
  const text = chunk.toString("utf8").trim();
  if (text) console.log(`[gopls] ${text}`);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

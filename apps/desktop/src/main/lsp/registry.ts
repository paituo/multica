import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { startSession, type LspSession, type StartFailure } from "./session";

/**
 * The gopls sessions of this process, keyed by workspace root.
 *
 * The key is the **worktree path**, not the window: every task has its own
 * checkout with its own `go.mod`, and gopls builds one index per module, so two
 * worktrees can never share a process. Keying by path does mean two windows on
 * the same task share one server — and that closing one of them does not tear
 * down the index the other is still using.
 *
 * Reference counting, not window lifetime, decides when a server dies:
 *
 * - last window detaches → 30 s grace, so closing and immediately reopening the
 *   viewer does not restart a multi-second index build;
 * - more than `MAX_LIVE_SESSIONS` roots touched → evict the least recently used
 *   unattached one. Indexing a Go module costs 200–400 MB, so three live
 *   sessions is the ceiling that keeps a six-task day from becoming 2 GB.
 *
 * A renderer never names a path: `attach` is called with the roots the window
 * was registered with, and the IPC layer resolves the directory. The handle it
 * gets back is a random id tied to that window, so one window cannot address
 * another's session.
 */

const DETACH_GRACE_MS = 30_000;
const MAX_LIVE_SESSIONS = 3;

type Entry = {
  session: LspSession;
  /** Attached webContents ids. */
  attachments: Set<number>;
  /** Pending grace timer after the last detach. */
  closing: NodeJS.Timeout | null;
  lastUsed: number;
};

type Handle = { key: string; webContentsId: number };

const sessions = new Map<string, Entry>();
/** sessionId → what it points at. */
const handles = new Map<string, Handle>();
/**
 * Roots whose server is being started right now.
 *
 * Two viewers opening Go files in the same module at the same time both find no
 * entry yet, so without this both would spawn a `gopls` for one root; the second
 * `sessions.set` then overwrites the first, leaving an orphan process nobody
 * owns (and blowing past `MAX_LIVE_SESSIONS`). The loser of the race joins the
 * winner's start instead.
 */
const starting = new Map<string, Promise<LspSession | StartFailure>>();
/** `${key}\0${webContentsId}` → sessionId, so a window attaching twice reuses one handle. */
const byWindow = new Map<string, string>();
/** key → unsubscribe from the server's message stream. */
const feedUnsubscribers = new Map<string, () => void>();

/** Who receives server messages for a session. Wired by the IPC layer. */
let deliver: ((webContentsId: number, sessionId: string, message: unknown) => void) | null = null;

export function setMessageSink(
  sink: (webContentsId: number, sessionId: string, message: unknown) => void,
): void {
  deliver = sink;
}

export type AttachResult =
  | { ok: true; sessionId: string; root: string; server: string }
  | StartFailure
  | { ok: false; reason: "failed"; message: string };

export async function attachSession(
  webContentsId: number,
  root: string,
): Promise<AttachResult> {
  const key = await realpath(root).catch(() => root);

  const existing = byWindow.get(windowKey(key, webContentsId));
  if (existing) {
    const entry = sessions.get(key);
    if (entry?.session.alive) {
      entry.lastUsed = Date.now();
      return { ok: true, sessionId: existing, root: entry.session.root, server: entry.session.server };
    }
    // The server died under us; forget the stale handle and start over.
    forget(existing);
  }

  let entry = sessions.get(key);
  /**
   * A server whose process has already exited must never be handed out again.
   *
   * The renderer's `client.stop()` sends `shutdown` + `exit`, so `gopls` is gone
   * the moment a Go tab closes — but the registry entry survives for the 30 s
   * grace window. Re-opening the file inside that window used to return that
   * dead entry with `ok: true`; the new language client then waited for an
   * `initialize` answer that could never come, timed out, and the breadcrumb
   * read "符号服务出错" on every Go file until the grace timer fired.
   */
  if (entry && !entry.session.alive) {
    teardown(key, entry);
    entry = undefined;
  }

  if (!entry) {
    // The ceiling is applied *before* starting: eviction is only allowed for an
    // unattached session, and doing it afterwards would briefly exceed it.
    await evictIfNeeded();
    let pendingStart = starting.get(key);
    if (!pendingStart) {
      pendingStart = startSession(key, key);
      starting.set(key, pendingStart);
      // Cleared on either outcome: a failed start must be retried by the next
      // attach rather than cached forever.
      void pendingStart.finally(() => {
        if (starting.get(key) === pendingStart) starting.delete(key);
      });
    }
    const started = await pendingStart;
    if ("ok" in started) return started;

    // Another attach on this root may have won the race while we awaited.
    entry = sessions.get(key);
    if (!entry) {
      entry = { session: started, attachments: new Set(), closing: null, lastUsed: Date.now() };
      sessions.set(key, entry);
      // One subscription per process, not per attach: every attached window gets
      // the same frames, filtered by the handle it owns.
      feedUnsubscribers.set(
        key,
        started.subscribe((message) => broadcast(key, message)),
      );
    }
  }

  // The server can also die between the start and this line (a bad module graph
  // kills gopls almost immediately). Reporting that as "no server" is honest;
  // handing back a handle to a dead process is what the reader cannot act on.
  if (!entry || !entry.session.alive) {
    return { ok: false, reason: "failed", message: "gopls exited while attaching" };
  }

  if (entry.closing) {
    clearTimeout(entry.closing);
    entry.closing = null;
  }
  entry.attachments.add(webContentsId);
  entry.lastUsed = Date.now();

  const sessionId = randomUUID();
  handles.set(sessionId, { key, webContentsId });
  byWindow.set(windowKey(key, webContentsId), sessionId);
  return { ok: true, sessionId, root: entry.session.root, server: entry.session.server };
}

/** Resolves a handle the renderer sent back, refusing handles from other windows. */
export function sessionForHandle(webContentsId: number, sessionId: string): LspSession | null {
  const handle = handles.get(sessionId);
  if (!handle || handle.webContentsId !== webContentsId) return null;
  const entry = sessions.get(handle.key);
  if (!entry || !entry.session.alive) return null;
  entry.lastUsed = Date.now();
  return entry.session;
}

export function detachSession(webContentsId: number, sessionId: string): void {
  const handle = handles.get(sessionId);
  if (!handle) return;
  forget(sessionId);
  release(handle.key, webContentsId);
}

/** Called when a window closes: drops every handle it held in one pass. */
export function detachWindow(webContentsId: number): void {
  const released = new Set<string>();
  for (const [sessionId, handle] of [...handles]) {
    if (handle.webContentsId !== webContentsId) continue;
    forget(sessionId);
    released.add(handle.key);
  }
  for (const key of released) release(key, webContentsId);
}

function forget(sessionId: string): void {
  const handle = handles.get(sessionId);
  handles.delete(sessionId);
  if (!handle) return;
  const composite = windowKey(handle.key, handle.webContentsId);
  if (byWindow.get(composite) === sessionId) byWindow.delete(composite);
}

function broadcast(key: string, message: unknown): void {
  if (!deliver) return;
  for (const [sessionId, handle] of handles) {
    if (handle.key !== key) continue;
    deliver(handle.webContentsId, sessionId, message);
  }
}

function release(key: string, webContentsId: number): void {
  const entry = sessions.get(key);
  if (!entry) return;
  entry.attachments.delete(webContentsId);
  if (entry.attachments.size > 0) return;
  if (entry.closing) return;
  entry.closing = setTimeout(() => {
    const current = sessions.get(key);
    if (!current || current.attachments.size > 0) return;
    teardown(key, current);
  }, DETACH_GRACE_MS);
  // A pending grace timer must not keep the app alive on quit.
  entry.closing.unref?.();
}

function teardown(key: string, entry: Entry): void {
  if (entry.closing) {
    clearTimeout(entry.closing);
    entry.closing = null;
  }
  sessions.delete(key);
  feedUnsubscribers.get(key)?.();
  feedUnsubscribers.delete(key);
  entry.session.dispose();
}

async function evictIfNeeded(): Promise<void> {
  if (sessions.size < MAX_LIVE_SESSIONS) return;
  const evictable = [...sessions.entries()]
    .filter(([, entry]) => entry.attachments.size === 0)
    .sort((left, right) => left[1].lastUsed - right[1].lastUsed);
  if (evictable.length === 0) return;
  const [key, entry] = evictable[0];
  teardown(key, entry);
}

function windowKey(key: string, webContentsId: number): string {
  return `${key}\u0000${webContentsId}`;
}

/** Test/reset hook: kills every server and forgets every handle. */
export function shutdownAllSessions(): void {
  for (const [key, entry] of [...sessions]) teardown(key, entry);
  handles.clear();
  byWindow.clear();
  sessions.clear();
  starting.clear();
}

/** Introspection for tests and the dev diagnostics line. */
export function sessionSnapshot(): { key: string; attachments: number; alive: boolean }[] {
  return [...sessions.entries()].map(([key, entry]) => ({
    key,
    attachments: entry.attachments.size,
    alive: entry.session.alive,
  }));
}

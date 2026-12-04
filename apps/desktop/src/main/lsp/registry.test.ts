import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Session bookkeeping: who shares a server, and when it dies.
 *
 * `startSession` is mocked — spawning `gopls` in a unit test would tie the
 * suite to a toolchain install. What is under test is the ownership rule, which
 * is the part that decides whether a six-task day costs 500 MB or 2 GB.
 */

const fake = vi.hoisted(() => {
  type Fake = {
    key: string;
    root: string;
    server: string;
    alive: boolean;
    send: (message: unknown) => void;
    subscribe: () => () => void;
    onExit: () => () => void;
    dispose: () => void;
  };
  return { started: [] as Fake[], disposed: [] as string[] };
});

vi.mock("./session", () => ({
  startSession: vi.fn(async (root: string, key: string) => {
    const session = {
      key,
      root,
      server: "gopls (test)",
      alive: true,
      send: () => {},
      subscribe: () => () => {},
      onExit: () => () => {},
      dispose: () => {
        session.alive = false;
        fake.disposed.push(key);
      },
    };
    fake.started.push(session);
    return session;
  }),
}));

const {
  attachSession,
  detachSession,
  detachWindow,
  sessionForHandle,
  sessionSnapshot,
  setMessageSink,
  shutdownAllSessions,
} = await import("./registry");

const GRACE_MS = 30_000;

beforeEach(() => {
  vi.useFakeTimers();
  fake.started.length = 0;
  fake.disposed.length = 0;
  setMessageSink(() => {});
});

afterEach(() => {
  shutdownAllSessions();
  vi.useRealTimers();
});

describe("attachSession", () => {
  it("reuses the server for the same root and the same window", async () => {
    const first = await attachSession(1, "/repo/task-a");
    const second = await attachSession(1, "/repo/task-a");

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    // The handle is stable within one window: a second attach must not create a
    // second client for the same document set.
    expect(second.sessionId).toBe(first.sessionId);
    expect(fake.started).toHaveLength(1);
  });

  it("shares one server between two windows on the same worktree", async () => {
    const one = await attachSession(1, "/repo/task-a");
    const two = await attachSession(2, "/repo/task-a");

    if (!one.ok || !two.ok) throw new Error("attach failed");
    // Different handles — one window closing must not silence the other — but
    // one process, because the module graph is the same.
    expect(two.sessionId).not.toBe(one.sessionId);
    expect(fake.started).toHaveLength(1);
    expect(sessionSnapshot()).toEqual([
      { key: "/repo/task-a", attachments: 2, alive: true },
    ]);
  });

  it("starts a separate server per worktree", async () => {
    await attachSession(1, "/repo/task-a");
    await attachSession(2, "/repo/task-b");

    expect(fake.started.map((session) => session.key)).toEqual([
      "/repo/task-a",
      "/repo/task-b",
    ]);
  });

  it("refuses a handle from another window", async () => {
    const attached = await attachSession(1, "/repo/task-a");
    if (!attached.ok) throw new Error("attach failed");

    expect(sessionForHandle(2, attached.sessionId)).toBeNull();
    expect(sessionForHandle(1, attached.sessionId)).not.toBeNull();
  });

  it("restarts the server when its process died inside the grace window", async () => {
    const first = await attachSession(1, "/repo/task-a");
    if (!first.ok) throw new Error("attach failed");
    detachSession(1, first.sessionId);

    // The renderer's `client.stop()` already made gopls exit, but the entry is
    // still inside its 30 s grace window. Handing that dead session back made
    // the next client wait forever for `initialize`, which the window reported
    // as "符号服务出错" on every Go file.
    const dead = fake.started[0];
    if (!dead) throw new Error("no session started");
    dead.alive = false;

    const again = await attachSession(1, "/repo/task-a");
    if (!again.ok) throw new Error("attach failed");

    expect(again.sessionId).not.toBe(first.sessionId);
    expect(fake.started).toHaveLength(2);
    expect(again.server).toBe("gopls (test)");
  });

  it("starts one server when two windows attach the same root at once", async () => {
    const [one, two] = await Promise.all([
      attachSession(1, "/repo/task-a"),
      attachSession(2, "/repo/task-a"),
    ]);

    expect(one.ok && two.ok).toBe(true);
    // Both found no entry; without the in-flight registry they would each spawn
    // a gopls and one of them would become an orphan process.
    expect(fake.started).toHaveLength(1);
    expect(sessionSnapshot()).toEqual([
      { key: "/repo/task-a", attachments: 2, alive: true },
    ]);
  });
});

describe("detach", () => {
  it("keeps the server alive for the grace period after the last detach", async () => {
    const attached = await attachSession(1, "/repo/task-a");
    if (!attached.ok) throw new Error("attach failed");

    detachSession(1, attached.sessionId);
    vi.advanceTimersByTime(GRACE_MS - 1);
    // Reopening the viewer within 30 s must not pay for a fresh index.
    expect(fake.disposed).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(fake.disposed).toEqual(["/repo/task-a"]);
    expect(sessionSnapshot()).toEqual([]);
  });

  it("cancels the grace timer when the same window re-attaches", async () => {
    const first = await attachSession(1, "/repo/task-a");
    if (!first.ok) throw new Error("attach failed");
    detachSession(1, first.sessionId);

    vi.advanceTimersByTime(GRACE_MS / 2);
    const again = await attachSession(1, "/repo/task-a");
    vi.advanceTimersByTime(GRACE_MS);

    expect(again.ok).toBe(true);
    expect(fake.disposed).toEqual([]);
  });

  it("keeps the server when one of two windows detaches", async () => {
    const one = await attachSession(1, "/repo/task-a");
    const two = await attachSession(2, "/repo/task-a");
    if (!one.ok || !two.ok) throw new Error("attach failed");

    detachSession(1, one.sessionId);
    vi.advanceTimersByTime(GRACE_MS);

    expect(fake.disposed).toEqual([]);
    expect(sessionSnapshot()).toEqual([
      { key: "/repo/task-a", attachments: 1, alive: true },
    ]);
  });

  it("detachWindow drops every handle the window held", async () => {
    await attachSession(1, "/repo/task-a");
    await attachSession(1, "/repo/task-b");
    detachWindow(1);
    vi.advanceTimersByTime(GRACE_MS);

    expect(fake.disposed.sort()).toEqual(["/repo/task-a", "/repo/task-b"]);
  });
});

describe("ceiling", () => {
  it("evicts the least recently used unattached session when a fourth root appears", async () => {
    const a = await attachSession(1, "/repo/a");
    await attachSession(2, "/repo/b");
    await attachSession(3, "/repo/c");
    if (!a.ok) throw new Error("attach failed");

    // `a` is now unattached and inside its grace window; the fourth attach is
    // the moment to reclaim it rather than start a fourth index.
    detachSession(1, a.sessionId);
    await attachSession(4, "/repo/d");

    expect(fake.disposed).toEqual(["/repo/a"]);
    expect(fake.started.map((session) => session.key)).toContain("/repo/d");
  });
});

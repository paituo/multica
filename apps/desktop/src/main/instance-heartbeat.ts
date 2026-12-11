import { mkdir, stat, utimes, writeFile } from "fs/promises";
import { join } from "path";

/**
 * Liveness beacon for a desktop instance.
 *
 * The server picker must not offer an instance that is already running in
 * another window: two processes on one userData directory fight over Chromium's
 * LevelDB profile and over the single-instance lock, and two daemons racing on
 * one profile restart each other's tasks. Electron's own lock cannot be
 * inspected from a *different* userData, so each instance leaves this file
 * behind and every instance reads the others'.
 *
 * Freshness is decided by mtime, not by content: a crashed process leaves the
 * file in place, and only the passage of time tells us it is gone.
 */

export const HEARTBEAT_FILENAME = "instance.heartbeat";

/** Refresh cadence. Cheap enough to be a plain interval. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Anything older than three missed beats is treated as dead. Wide enough to
 * survive a suspended laptop or a stalled event loop, short enough that a
 * crashed window does not lock its instance out for long.
 */
export const HEARTBEAT_STALE_MS = 90_000;

export function heartbeatPath(userDataPath: string): string {
  return join(userDataPath, HEARTBEAT_FILENAME);
}

export async function writeHeartbeat(userDataPath: string): Promise<void> {
  await mkdir(userDataPath, { recursive: true });
  // The pid is diagnostic only; liveness comes from mtime.
  await writeFile(heartbeatPath(userDataPath), `${process.pid}\n`, "utf-8");
}

/**
 * Starts refreshing the beacon and returns a stop function. `unref()` keeps
 * the timer from holding the process alive during shutdown.
 */
export function startHeartbeat(
  userDataPath: string,
  intervalMs: number = HEARTBEAT_INTERVAL_MS,
): () => void {
  const tick = () => {
    void writeHeartbeat(userDataPath).catch(() => {
      // A failure here only costs accuracy in another window's picker; it is
      // never a reason to disturb the running session.
    });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function isInstanceRunning(
  userDataPath: string,
  options: { now?: number; staleMs?: number } = {},
): Promise<boolean> {
  const now = options.now ?? Date.now();
  const staleMs = options.staleMs ?? HEARTBEAT_STALE_MS;
  try {
    const stats = await stat(heartbeatPath(userDataPath));
    return now - stats.mtimeMs < staleMs;
  } catch {
    return false;
  }
}

/** Test seam: backdate a beacon to simulate a dead instance. */
export async function ageHeartbeat(
  userDataPath: string,
  ageMs: number,
): Promise<void> {
  const at = new Date(Date.now() - ageMs);
  await utimes(heartbeatPath(userDataPath), at, at);
}

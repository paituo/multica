// @vitest-environment node
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ageHeartbeat,
  HEARTBEAT_STALE_MS,
  heartbeatPath,
  isInstanceRunning,
  writeHeartbeat,
} from "./instance-heartbeat";

describe("instance heartbeat", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "multica-heartbeat-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reports an instance with no beacon as not running", async () => {
    // Fresh installs and instances that never launched have no file at all.
    expect(await isInstanceRunning(dir)).toBe(false);
  });

  it("reports a freshly written beacon as running", async () => {
    await writeHeartbeat(dir);
    expect(await isInstanceRunning(dir)).toBe(true);
  });

  it("creates the directory if it does not exist yet", async () => {
    const nested = join(dir, "does", "not", "exist");
    await writeHeartbeat(nested);
    expect(await isInstanceRunning(nested)).toBe(true);
  });

  it("treats a stale beacon as dead", async () => {
    // A crashed process leaves the file behind; only elapsed time reveals it.
    await writeHeartbeat(dir);
    await ageHeartbeat(dir, HEARTBEAT_STALE_MS + 1_000);
    expect(await isInstanceRunning(dir)).toBe(false);
  });

  it("still counts a beacon that missed one beat", async () => {
    // A suspended laptop must not be mistaken for a dead instance, or the
    // picker would let a second window into a directory that is still held.
    await writeHeartbeat(dir);
    await ageHeartbeat(dir, HEARTBEAT_STALE_MS - 30_000);
    expect(await isInstanceRunning(dir)).toBe(true);
  });

  it("puts the beacon inside the instance directory", async () => {
    expect(heartbeatPath(dir)).toBe(join(dir, "instance.heartbeat"));
  });
});

// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigration, hasStoredSession, planMigration } from "./migration";

const SELF_HOSTED = "http://10.1.6.137:3100";

describe("planMigration", () => {
  let root: string;
  let appDataPath: string;
  let configPath: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "multica-migrate-"));
    appDataPath = join(root, "Roaming");
    configPath = join(root, "home", ".multica", "desktop.json");
    await mkdir(appDataPath, { recursive: true });
    await mkdir(join(root, "home", ".multica"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeLegacyConfig(apiUrl: string): Promise<void> {
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: 1, apiUrl }),
      "utf-8",
    );
  }

  it("does nothing when no legacy config exists", async () => {
    const plan = planMigration({ configPath, appDataPath });
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("no-legacy-config");
  });

  it("does nothing when the legacy config already targets the hosted API", async () => {
    // The overwhelming majority of installs; migrating them would move a
    // working directory out from under the running app for no reason.
    await writeLegacyConfig("https://api.multica.ai");
    const plan = planMigration({ configPath, appDataPath });
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("already-official");
  });

  it("leaves a corrupt config alone instead of guessing", async () => {
    await writeFile(configPath, "{ half", "utf-8");
    const plan = planMigration({ configPath, appDataPath });
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("invalid-legacy-config");
  });

  it("prepares a slugged instance for a self-hosted address", async () => {
    await writeLegacyConfig(SELF_HOSTED);
    const plan = planMigration({ configPath, appDataPath });
    expect(plan.needed).toBe(true);
    expect(plan.reason).toBe("ready");
    expect(plan.targetInstance).toBe("10-1-6-137-3100");
    expect(plan.targetUserDataPath).toBe(
      join(appDataPath, "Multica-10-1-6-137-3100"),
    );
  });

  it("skips when the target already holds a session", async () => {
    await writeLegacyConfig(SELF_HOSTED);
    await mkdir(join(appDataPath, "Multica-10-1-6-137-3100", "Local Storage"), {
      recursive: true,
    });
    const plan = planMigration({ configPath, appDataPath });
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("target-exists");
  });
});

describe("applyMigration", () => {
  let root: string;
  let appDataPath: string;
  let configPath: string;
  let legacyUserData: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "multica-migrate-apply-"));
    appDataPath = join(root, "Roaming");
    configPath = join(root, "home", ".multica", "desktop.json");
    legacyUserData = join(appDataPath, "Multica");
    await mkdir(join(legacyUserData, "Local Storage", "leveldb"), {
      recursive: true,
    });
    await writeFile(join(legacyUserData, "Local Storage", "token.ldb"), "tok");
    await writeFile(join(legacyUserData, "window-state.json"), "{}");
    await mkdir(join(root, "home", ".multica"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: 1, apiUrl: SELF_HOSTED }),
      "utf-8",
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function plan() {
    return planMigration({ configPath, appDataPath });
  }

  it("copies the session and writes the instance's own desktop.json", async () => {
    const result = applyMigration(plan(), { migrateSession: true });
    expect(result.applied).toBe(true);
    expect(result.warnings).toEqual([]);

    const target = join(appDataPath, "Multica-10-1-6-137-3100");
    expect(await readFile(join(target, "Local Storage", "token.ldb"), "utf-8")).toBe(
      "tok",
    );
    const config = JSON.parse(
      await readFile(join(target, "desktop.json"), "utf-8"),
    );
    expect(config.apiUrl).toBe(SELF_HOSTED);
    // Derived rather than copied so a stale wsUrl in the old file cannot
    // outlive the address it belonged to.
    expect(config.wsUrl).toBe("ws://10.1.6.137:3100/ws");
  });

  it("parks the originals instead of deleting them", async () => {
    const result = applyMigration(plan(), { migrateSession: true });
    expect(result.plan.backupUserDataPath).toContain("Multica.legacy-");
    // The old directory is gone from its original location…
    await expect(stat(legacyUserData)).rejects.toThrow();
    // …but recoverable.
    expect(await stat(result.plan.backupUserDataPath!)).toBeTruthy();
    expect(await stat(result.plan.backupConfigPath!)).toBeTruthy();
  });

  it("is idempotent: a second run finds nothing to do", async () => {
    applyMigration(plan(), { migrateSession: true });
    const second = plan();
    expect(second.needed).toBe(false);
    expect(second.reason).toBe("no-legacy-config");
  });

  it("honours --no-migrate-session by skipping the profile copy", async () => {
    const result = applyMigration(plan(), { migrateSession: false });
    expect(result.applied).toBe(true);
    const target = join(appDataPath, "Multica-10-1-6-137-3100");
    expect(await hasStoredSession(target)).toBe(false);
    // The address is still recorded, so the instance is usable — it just asks
    // for a verification code.
    expect(await stat(join(target, "desktop.json"))).toBeTruthy();
  });

  it("leaves everything untouched when no migration is needed", async () => {
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: 1, apiUrl: "https://api.multica.ai" }),
      "utf-8",
    );
    const result = applyMigration(plan(), { migrateSession: true });
    expect(result.applied).toBe(false);
    expect(await stat(legacyUserData)).toBeTruthy();
  });
});

// @vitest-environment node
import { mkdir, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRegistry, saveRecord } from "./instance-registry";
import {
  addInstance,
  instanceKey,
  listInstances,
  recordLogin,
  relaunchArgsFor,
  removeInstance,
  useInstance,
  userDataPathFor,
  type InstanceDeps,
} from "./instance-service";

const SELF_HOSTED = "http://10.1.6.137:3100";

describe("instance service", () => {
  let root: string;
  let appDataPath: string;
  let registryPath: string;
  let running: Set<string>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "multica-instances-"));
    appDataPath = join(root, "Roaming");
    registryPath = join(root, "home", ".multica", "desktop-instances.json");
    running = new Set();
    await mkdir(appDataPath, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function deps(overrides: Partial<InstanceDeps> = {}): InstanceDeps {
    return {
      registryPath,
      appDataPath,
      currentInstance: null,
      isRunning: async (path) => running.has(path),
      ...overrides,
    };
  }

  describe("listInstances", () => {
    it("puts the current instance first and pending entries last", async () => {
      await saveRecord(
        { instance: "default", apiUrl: "https://api.multica.ai", email: "me@example.com", name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: "w@example.com", name: null, lastUsedAt: 9, pending: false, unreachable: false },
        registryPath,
      );
      await saveRecord(
        { instance: "new", apiUrl: "http://new:1", email: null, name: null, lastUsedAt: 99, pending: true, unreachable: false },
        registryPath,
      );

      const views = await listInstances(deps({ currentInstance: "default" }));
      expect(views.map((v) => v.instance)).toEqual(["default", "work", "new"]);
      expect(views[0].current).toBe(true);
    });

    it("labels an entry by account, falling back to the host", async () => {
      await saveRecord(
        { instance: "a", apiUrl: SELF_HOSTED, email: "a@example.com", name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      await saveRecord(
        { instance: "b", apiUrl: "http://10.1.6.200:3100", email: null, name: null, lastUsedAt: 2, pending: true, unreachable: false },
        registryPath,
      );
      const views = await listInstances(deps());
      expect(views.find((v) => v.instance === "a")?.label).toBe("a@example.com");
      expect(views.find((v) => v.instance === "b")?.label).toBe(
        "10.1.6.200:3100",
      );
    });

    it("never reports the current instance as running", async () => {
      // It is running, of course — but flagging it would disable the row the
      // user is already on.
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      running.add(userDataPathFor("work", appDataPath));
      const views = await listInstances(deps({ currentInstance: "work" }));
      expect(views[0].running).toBe(false);
      expect(views[0].current).toBe(true);
    });

    it("marks another live instance as running", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      running.add(userDataPathFor("work", appDataPath));
      const views = await listInstances(deps());
      expect(views[0].running).toBe(true);
    });
  });

  describe("addInstance", () => {
    it("derives the instance name from the address", async () => {
      const result = await addInstance(
        { apiUrl: SELF_HOSTED },
        { ...deps(), probe: async () => true },
      );
      expect(result).toMatchObject({
        ok: true,
        instance: "10-1-6-137-3100",
        unreachable: false,
        reused: false,
      });
      const registry = await readRegistry(registryPath);
      // Added but not signed in yet: greyed out until the login completes.
      expect(registry.instances[0].pending).toBe(true);
    });

    it("reuses an existing entry for the same address", async () => {
      // One server, one account: a second row could only fight the first.
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: "w@example.com", name: "W", lastUsedAt: 5, pending: false, unreachable: false },
        registryPath,
      );
      const result = await addInstance(
        { apiUrl: `${SELF_HOSTED}/` },
        { ...deps(), probe: async () => true },
      );
      expect(result).toMatchObject({ ok: true, instance: "work", reused: true });
      const registry = await readRegistry(registryPath);
      expect(registry.instances).toHaveLength(1);
      expect(registry.instances[0].email).toBe("w@example.com");
    });

    it("keeps the entry when the probe fails", async () => {
      // Self-signed certificates and offline servers are legitimate setups;
      // the login attempt is the real test.
      const result = await addInstance(
        { apiUrl: SELF_HOSTED },
        { ...deps(), probe: async () => false },
      );
      expect(result).toMatchObject({ ok: true, unreachable: true });
    });

    it("rejects an unusable address", async () => {
      const result = await addInstance(
        { apiUrl: "not a url" },
        { ...deps(), probe: async () => true },
      );
      expect(result.ok).toBe(false);
    });

    it("honours an explicit instance name", async () => {
      const result = await addInstance(
        { apiUrl: SELF_HOSTED, instance: "office" },
        { ...deps(), probe: async () => true },
      );
      expect(result).toMatchObject({ ok: true, instance: "office" });
    });

    it("rejects an instance name that could escape appData", async () => {
      const result = await addInstance(
        { apiUrl: SELF_HOSTED, instance: "../evil" },
        { ...deps(), probe: async () => true },
      );
      expect(result.ok).toBe(false);
    });
  });

  describe("useInstance", () => {
    it("rejects an unknown instance", async () => {
      expect(await useInstance({ instance: "nope" }, deps())).toMatchObject({
        ok: false,
        error: "unknown instance",
      });
    });

    it("does not relaunch when already on that instance", async () => {
      await saveRecord(
        { instance: "default", apiUrl: "https://api.multica.ai", email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      const result = await useInstance({ instance: "default" }, deps());
      expect(result).toMatchObject({ ok: true, relaunch: false });
    });

    it("refuses an instance that another window owns", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      running.add(userDataPathFor("work", appDataPath));
      expect(await useInstance({ instance: "work" }, deps())).toMatchObject({
        ok: false,
        error: "already-running",
      });
    });

    it("returns the launch arguments for a switch", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      const result = await useInstance({ instance: "work" }, deps());
      expect(result).toMatchObject({ ok: true, relaunch: true });
      if (result.ok) expect(result.args).toEqual(["--instance=work"]);
    });
  });

  describe("relaunchArgsFor", () => {
    it("replaces a previous instance selector", async () => {
      // Carrying the old --instance forward would make the relaunch reopen
      // the instance the user just left.
      expect(
        relaunchArgsFor("work", ["--instance=old", "--disable-gpu"]),
      ).toEqual(["--disable-gpu", "--instance=work"]);
    });

    it("drops a stale server url", async () => {
      expect(
        relaunchArgsFor("work", [`--server-url=${SELF_HOSTED}`, "--foo=1"]),
      ).toEqual(["--foo=1", "--instance=work"]);
    });

    it("starts the default instance with no selector", async () => {
      expect(relaunchArgsFor(null, ["--instance=work"])).toEqual([]);
    });
  });

  describe("removeInstance", () => {
    it("refuses to delete the instance in use", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      const result = await removeInstance(
        { instance: "work" },
        { ...deps({ currentInstance: "work" }), removeDir: async () => {} },
      );
      expect(result).toMatchObject({ ok: false, error: "current-instance" });
    });

    it("removes only the registry entry by default", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      let removed = false;
      await removeInstance(
        { instance: "work" },
        { ...deps(), removeDir: async () => { removed = true; } },
      );
      expect(removed).toBe(false);
      expect((await readRegistry(registryPath)).instances).toEqual([]);
    });

    it("deletes the directory when asked", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      const paths: string[] = [];
      await removeInstance(
        { instance: "work", deleteData: true },
        { ...deps(), removeDir: async (p) => { paths.push(p); } },
      );
      expect(paths).toEqual([userDataPathFor("work", appDataPath)]);
    });

    it("refuses to delete a running instance's data", async () => {
      await saveRecord(
        { instance: "work", apiUrl: SELF_HOSTED, email: null, name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      running.add(userDataPathFor("work", appDataPath));
      const result = await removeInstance(
        { instance: "work", deleteData: true },
        { ...deps(), removeDir: async () => {} },
      );
      expect(result).toMatchObject({ ok: false, error: "already-running" });
    });
  });

  describe("recordLogin", () => {
    it("labels the instance and clears the pending marker", async () => {
      await saveRecord(
        { instance: "default", apiUrl: "https://api.multica.ai", email: null, name: null, lastUsedAt: 1, pending: true, unreachable: false },
        registryPath,
      );
      await recordLogin(
        { email: "me@example.com", name: "Me" },
        { registryPath, currentInstance: null, apiUrl: "https://api.multica.ai" },
      );
      const [record] = (await readRegistry(registryPath)).instances;
      expect(record.email).toBe("me@example.com");
      expect(record.name).toBe("Me");
      expect(record.pending).toBe(false);
    });

    it("keeps a previously known email when the token omits it", async () => {
      // The renewal path can drop `email` from the JWT; the picker should not
      // lose the label because of it.
      await saveRecord(
        { instance: "default", apiUrl: "https://api.multica.ai", email: "old@example.com", name: null, lastUsedAt: 1, pending: false, unreachable: false },
        registryPath,
      );
      await recordLogin(
        { email: null, name: null },
        { registryPath, currentInstance: null, apiUrl: "https://api.multica.ai" },
      );
      expect((await readRegistry(registryPath)).instances[0].email).toBe(
        "old@example.com",
      );
    });
  });

  describe("keys", () => {
    it("maps the default instance to its registry key", () => {
      expect(instanceKey(null)).toBe("default");
      expect(instanceKey("work")).toBe("work");
    });
  });
});

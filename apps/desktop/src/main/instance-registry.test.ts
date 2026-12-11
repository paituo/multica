// @vitest-environment node
import { mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteRecord,
  findRecord,
  mostRecentInstance,
  parseRegistry,
  readRegistry,
  removeRecord,
  sameAddress,
  saveRecord,
  upsertRecord,
  writeRegistry,
  type InstanceRecord,
} from "./instance-registry";

function record(overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    instance: "work",
    apiUrl: "http://10.1.6.137:3100",
    email: "a@example.com",
    name: "A",
    lastUsedAt: 1_000,
    pending: false,
    unreachable: false,
    ...overrides,
  };
}

describe("parseRegistry", () => {
  it("returns an empty registry for absent or broken files", () => {
    // A hand-edited registry must never block startup; the file is a cache.
    expect(parseRegistry("").instances).toEqual([]);
    expect(parseRegistry("{").instances).toEqual([]);
    expect(parseRegistry("[]").instances).toEqual([]);
    expect(parseRegistry('{"schemaVersion":2,"instances":[]}').instances).toEqual(
      [],
    );
  });

  it("drops invalid rows but keeps the rest", () => {
    const parsed = parseRegistry(
      JSON.stringify({
        schemaVersion: 1,
        instances: [
          { instance: "ok", apiUrl: "http://x:1" },
          { apiUrl: "http://missing-name:1" },
          { instance: "no-url" },
          "nonsense",
          null,
        ],
      }),
    );
    expect(parsed.instances.map((r) => r.instance)).toEqual(["ok"]);
  });

  it("normalizes missing optional fields", () => {
    const [only] = parseRegistry(
      JSON.stringify({
        schemaVersion: 1,
        instances: [{ instance: "x", apiUrl: "http://x:1" }],
      }),
    ).instances;
    expect(only).toEqual({
      instance: "x",
      apiUrl: "http://x:1",
      email: null,
      name: null,
      lastUsedAt: 0,
      pending: false,
      unreachable: false,
    });
  });

  it("lets the last duplicate win", () => {
    const parsed = parseRegistry(
      JSON.stringify({
        schemaVersion: 1,
        instances: [
          { instance: "x", apiUrl: "http://old:1", lastUsedAt: 1 },
          { instance: "x", apiUrl: "http://new:1", lastUsedAt: 2 },
        ],
      }),
    );
    expect(parsed.instances).toHaveLength(1);
    expect(parsed.instances[0].apiUrl).toBe("http://new:1");
  });
});

describe("upsertRecord", () => {
  it("appends a new instance", () => {
    const next = upsertRecord({ schemaVersion: 1, instances: [] }, record());
    expect(next.instances).toHaveLength(1);
  });

  it("updates the address without losing the stored account", () => {
    // The whole point of keying on instance rather than address: a server
    // moving to a new IP must not create a second entry or drop the login.
    const next = upsertRecord(
      { schemaVersion: 1, instances: [record()] },
      record({ apiUrl: "http://10.1.6.200:3100", email: null, name: null }),
    );
    expect(next.instances).toHaveLength(1);
    expect(next.instances[0].apiUrl).toBe("http://10.1.6.200:3100");
    expect(next.instances[0].email).toBe("a@example.com");
  });

  it("keeps the newer lastUsedAt", () => {
    const next = upsertRecord(
      { schemaVersion: 1, instances: [record({ lastUsedAt: 5_000 })] },
      record({ lastUsedAt: 1_000 }),
    );
    expect(next.instances[0].lastUsedAt).toBe(5_000);
  });

  it("clears pending once a login completes", () => {
    const next = upsertRecord(
      { schemaVersion: 1, instances: [record({ pending: true })] },
      record({ pending: false }),
    );
    expect(next.instances[0].pending).toBe(false);
  });

  it("does not resurrect pending on an already signed-in instance", () => {
    const next = upsertRecord(
      { schemaVersion: 1, instances: [record({ pending: false })] },
      record({ pending: true }),
    );
    expect(next.instances[0].pending).toBe(false);
  });
});

describe("removeRecord / findRecord", () => {
  it("removes only the named instance", () => {
    const registry = {
      schemaVersion: 1 as const,
      instances: [record({ instance: "a" }), record({ instance: "b" })],
    };
    expect(removeRecord(registry, "a").instances.map((r) => r.instance)).toEqual(
      ["b"],
    );
  });

  it("finds by instance name", () => {
    const registry = { schemaVersion: 1 as const, instances: [record()] };
    expect(findRecord(registry, "work")?.apiUrl).toBe("http://10.1.6.137:3100");
    expect(findRecord(registry, "nope")).toBeNull();
  });
});

describe("mostRecentInstance", () => {
  it("ignores pending entries and picks the newest", () => {
    const registry = {
      schemaVersion: 1 as const,
      instances: [
        record({ instance: "old", lastUsedAt: 1 }),
        record({ instance: "new", lastUsedAt: 9 }),
        record({ instance: "pending", lastUsedAt: 99, pending: true }),
      ],
    };
    expect(mostRecentInstance(registry)?.instance).toBe("new");
  });

  it("returns null when nothing has ever signed in", () => {
    expect(
      mostRecentInstance({ schemaVersion: 1, instances: [] }),
    ).toBeNull();
  });
});

describe("sameAddress", () => {
  it("ignores trailing slashes and case", () => {
    expect(sameAddress("HTTPS://Api.Example.COM/", "https://api.example.com")).toBe(
      true,
    );
  });

  it("treats distinct ports as distinct servers", () => {
    expect(sameAddress("http://h:3100", "http://h:3180")).toBe(false);
  });
});

describe("file round trip", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "multica-registry-"));
    path = join(dir, "desktop-instances.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns an empty registry when the file is missing", async () => {
    expect((await readRegistry(path)).instances).toEqual([]);
  });

  it("writes and reads back", async () => {
    await writeRegistry({ schemaVersion: 1, instances: [record()] }, path);
    expect((await readRegistry(path)).instances[0].instance).toBe("work");
  });

  it("leaves no temp file behind", async () => {
    await writeRegistry({ schemaVersion: 1, instances: [record()] }, path);
    const files = await readdir(dir);
    expect(files).toEqual(["desktop-instances.json"]);
  });

  it("merges concurrent writers instead of clobbering", async () => {
    // Two instances may sign in at the same moment. `saveRecord` re-reads
    // before writing, so the second write keeps the first one's row.
    await saveRecord(record({ instance: "a", lastUsedAt: 1 }), path);
    await saveRecord(record({ instance: "b", lastUsedAt: 2 }), path);
    const merged = await readRegistry(path);
    expect(merged.instances.map((r) => r.instance).sort()).toEqual(["a", "b"]);
  });

  it("deletes a record and keeps siblings", async () => {
    await saveRecord(record({ instance: "a" }), path);
    await saveRecord(record({ instance: "b" }), path);
    await deleteRecord("a", path);
    expect((await readRegistry(path)).instances.map((r) => r.instance)).toEqual([
      "b",
    ]);
  });

  it("survives a corrupt file (cache semantics)", async () => {
    await writeFile(path, "}{ broken", "utf-8");
    expect((await readRegistry(path)).instances).toEqual([]);
  });
});

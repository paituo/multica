import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";

/**
 * Cross-instance registry of every server this machine has signed into.
 *
 * Why this file exists at all: the login token lives inside each instance's
 * userData directory (`Local Storage/leveldb`), and reading another
 * directory's live LevelDB from a different process is not something we can
 * do safely. The account label (email/name) therefore has to be mirrored
 * somewhere shared, or the server picker could only ever show a bare host.
 *
 * It is a cache, never a source of truth:
 *   • A missing or corrupt file degrades to "no history" — startup must not
 *     be blocked by it.
 *   • The key is the instance name, which is also the userData suffix, so an
 *     entry can always be resolved back to a directory. Addresses are
 *     attributes: changing a server's IP updates `apiUrl` without creating a
 *     second entry (and without losing the stored login).
 */

/** Reserved key for the default instance (the hosted service). */
export const DEFAULT_INSTANCE_KEY = "default";

export interface InstanceRecord {
  /**
   * Instance name. `default` is the hosted-service instance; every other
   * value maps to the userData directory `Multica-<instance>`.
   */
  instance: string;
  /** Server address last used by this instance. Mutable: IPs change. */
  apiUrl: string;
  /** Account email, read from the JWT payload after login. */
  email: string | null;
  /** Display name, when the token carried one. */
  name: string | null;
  /** Epoch milliseconds; drives "most recently used" ordering. */
  lastUsedAt: number;
  /**
   * Added by the user but never signed in. Shown greyed out so it can be
   * resumed later, and excluded from default-selection.
   */
  pending: boolean;
  /** Last health probe failed. Advisory only — login may still succeed. */
  unreachable: boolean;
}

export interface InstanceRegistry {
  schemaVersion: 1;
  instances: InstanceRecord[];
}

const EMPTY_REGISTRY: InstanceRegistry = { schemaVersion: 1, instances: [] };

export function registryPath(): string {
  return join(homedir(), ".multica", "desktop-instances.json");
}

export async function readRegistry(
  path: string = registryPath(),
): Promise<InstanceRegistry> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch {
    return { ...EMPTY_REGISTRY, instances: [] };
  }
  return parseRegistry(raw);
}

/**
 * Lenient parse: a hand-edited or half-written file must not brick startup.
 * Entries are validated individually so one bad row cannot drop the rest.
 */
export function parseRegistry(raw: string): InstanceRegistry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_REGISTRY, instances: [] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...EMPTY_REGISTRY, instances: [] };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.instances)) {
    return { ...EMPTY_REGISTRY, instances: [] };
  }

  const seen = new Set<string>();
  const instances: InstanceRecord[] = [];
  for (const row of obj.instances) {
    const record = parseRecord(row);
    if (!record) continue;
    // Later rows win, mirroring upsert semantics.
    if (seen.has(record.instance)) {
      const at = instances.findIndex((r) => r.instance === record.instance);
      if (at >= 0) instances[at] = record;
      continue;
    }
    seen.add(record.instance);
    instances.push(record);
  }
  return { schemaVersion: 1, instances };
}

function parseRecord(row: unknown): InstanceRecord | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const obj = row as Record<string, unknown>;
  const instance = typeof obj.instance === "string" ? obj.instance.trim() : "";
  const apiUrl = typeof obj.apiUrl === "string" ? obj.apiUrl.trim() : "";
  if (!instance || !apiUrl) return null;
  return {
    instance,
    apiUrl,
    email: typeof obj.email === "string" && obj.email ? obj.email : null,
    name: typeof obj.name === "string" && obj.name ? obj.name : null,
    lastUsedAt:
      typeof obj.lastUsedAt === "number" && Number.isFinite(obj.lastUsedAt)
        ? obj.lastUsedAt
        : 0,
    pending: obj.pending === true,
    unreachable: obj.unreachable === true,
  };
}

/**
 * Insert or update one entry, preserving everything else.
 *
 * Deliberately a read-merge-write rather than a long-lived in-memory cache:
 * two instances share this file, and the one that wrote last is not
 * necessarily the one that knows the most. `lastUsedAt` keeps the newer value
 * so a stale writer cannot push a recently used instance to the bottom.
 */
export function upsertRecord(
  registry: InstanceRegistry,
  record: InstanceRecord,
): InstanceRegistry {
  const next = registry.instances.slice();
  const at = next.findIndex((r) => r.instance === record.instance);
  if (at < 0) {
    next.push(record);
  } else {
    const prev = next[at];
    next[at] = {
      ...prev,
      ...record,
      email: record.email ?? prev.email,
      name: record.name ?? prev.name,
      lastUsedAt: Math.max(prev.lastUsedAt, record.lastUsedAt),
      // A signed-in record always clears the pending marker.
      pending: record.pending && prev.pending,
    };
  }
  return { schemaVersion: 1, instances: next };
}

export function removeRecord(
  registry: InstanceRegistry,
  instance: string,
): InstanceRegistry {
  return {
    schemaVersion: 1,
    instances: registry.instances.filter((r) => r.instance !== instance),
  };
}

/** Most recently used, ignoring entries that never completed a login. */
export function mostRecentInstance(
  registry: InstanceRegistry,
): InstanceRecord | null {
  let best: InstanceRecord | null = null;
  for (const record of registry.instances) {
    if (record.pending) continue;
    if (!best || record.lastUsedAt > best.lastUsedAt) best = record;
  }
  return best;
}

export function findRecord(
  registry: InstanceRegistry,
  instance: string,
): InstanceRecord | null {
  return registry.instances.find((r) => r.instance === instance) ?? null;
}

/** Address comparison that ignores cosmetic differences. */
export function sameAddress(a: string, b: string): boolean {
  return normalizeAddress(a) === normalizeAddress(b);
}

function normalizeAddress(value: string): string {
  return value.trim().replace(/\/+$/, "").toLowerCase();
}

export async function writeRegistry(
  registry: InstanceRegistry,
  path: string = registryPath(),
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Same pattern as updater-preferences: a torn write here would make every
  // instance lose its history on next start.
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, "utf-8");
  await rename(temporary, path);
}

export async function saveRecord(
  record: InstanceRecord,
  path: string = registryPath(),
): Promise<InstanceRegistry> {
  const current = await readRegistry(path);
  const next = upsertRecord(current, record);
  await writeRegistry(next, path);
  return next;
}

export async function deleteRecord(
  instance: string,
  path: string = registryPath(),
): Promise<void> {
  const current = await readRegistry(path);
  await writeRegistry(removeRecord(current, instance), path);
}

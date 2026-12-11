import { serverSlug, runtimeConfigFromApiUrl } from "../shared/runtime-config";
import {
  DEFAULT_INSTANCE_KEY,
  findRecord,
  readRegistry,
  sameAddress,
  saveRecord,
  deleteRecord,
  upsertRecord,
  writeRegistry,
  type InstanceRecord,
} from "./instance-registry";
import { instanceDirName } from "./portable-identity";
import { join } from "path";
import { validateInstanceName } from "./cli-args";
import type {
  AddInstanceRequest,
  AddInstanceResult,
  InstanceView,
  RemoveInstanceRequest,
  RemoveInstanceResult,
} from "../shared/instance-api";

/**
 * The decision layer behind the server picker.
 *
 * Everything here is pure or dependency-injected so the rules can be tested
 * without Electron: the caller supplies the registry path, the appData root,
 * which instance this process is, and how to probe liveness.
 */

export type {
  AddInstanceRequest,
  AddInstanceResult,
  InstanceView,
  RemoveInstanceRequest,
  RemoveInstanceResult,
};

export interface InstanceDeps {
  registryPath: string;
  appDataPath: string;
  /** `null` for the default (hosted) instance. */
  currentInstance: string | null;
  isRunning: (userDataPath: string) => Promise<boolean>;
}

/** Registry key ↔ CLI instance name. The default instance is `null` outside. */
export function instanceKey(instance: string | null): string {
  return instance ?? DEFAULT_INSTANCE_KEY;
}

export function instanceFromKey(key: string): string | null {
  return key === DEFAULT_INSTANCE_KEY ? null : key;
}

export function userDataPathFor(instance: string | null, appDataPath: string): string {
  return join(appDataPath, instanceDirName(instance));
}

/**
 * Ordering rule: the instance you are looking at first, then most recently
 * used, then anything never signed in (greyed out at the bottom rather than
 * competing for attention).
 */
export async function listInstances(deps: InstanceDeps): Promise<InstanceView[]> {
  const registry = await readRegistry(deps.registryPath);
  const currentKey = instanceKey(deps.currentInstance);

  const views = await Promise.all(
    registry.instances.map(async (record): Promise<InstanceView> => {
      const instance = instanceFromKey(record.instance);
      return {
        instance: record.instance,
        label: labelFor(record),
        apiUrl: record.apiUrl,
        email: record.email,
        name: record.name,
        lastUsedAt: record.lastUsedAt,
        pending: record.pending,
        unreachable: record.unreachable,
        // Probing the current instance would always say "running" and would
        // be pointless; it is flagged as current instead.
        running:
          record.instance === currentKey
            ? false
            : await deps.isRunning(userDataPathFor(instance, deps.appDataPath)),
        current: record.instance === currentKey,
      };
    }),
  );

  return views.sort(compareViews);
}

/**
 * Current first, then most recently used, then never-signed-in entries.
 * Relies on the `current` flag already set above rather than re-deriving it
 * from the key, so the ordering stays correct if the notion of "current" grows.
 */
function compareViews(a: InstanceView, b: InstanceView): number {
  if (a.current !== b.current) return a.current ? -1 : 1;
  if (a.pending !== b.pending) return a.pending ? 1 : -1;
  return b.lastUsedAt - a.lastUsedAt;
}

function labelFor(record: InstanceRecord): string {
  if (record.email) return record.email;
  if (record.name) return record.name;
  try {
    return new URL(record.apiUrl).host;
  } catch {
    return record.apiUrl;
  }
}

export async function addInstance(
  request: AddInstanceRequest,
  deps: InstanceDeps & { probe: (apiUrl: string) => Promise<boolean> },
): Promise<AddInstanceResult> {
  let normalized: string;
  try {
    normalized = runtimeConfigFromApiUrl(request.apiUrl).apiUrl;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const registry = await readRegistry(deps.registryPath);

  // Reuse before creating: one server may have exactly one account, so a
  // second entry for the same address could only ever fight the first.
  const existing = registry.instances.find((r) => sameAddress(r.apiUrl, normalized));
  const requestedName = request.instance?.trim() || null;
  if (requestedName) {
    const problem = validateInstanceName(requestedName);
    if (problem) return { ok: false, error: problem };
  }
  const instance = existing?.instance ?? requestedName ?? serverSlug(normalized);

  const unreachable = request.skipProbe
    ? false
    : !(await deps.probe(normalized));

  const now = Date.now();
  const next = upsertRecord(registry, {
    instance,
    apiUrl: normalized,
    email: existing?.email ?? null,
    name: existing?.name ?? null,
    lastUsedAt: existing?.lastUsedAt ?? now,
    // An existing signed-in entry stays signed in; a new one waits for login.
    pending: existing ? existing.pending : true,
    unreachable,
  });
  await writeRegistry(next, deps.registryPath);

  return { ok: true, instance, unreachable, reused: Boolean(existing) };
}

export interface UseInstanceOutcome {
  /** Whether the caller must relaunch, and with which arguments. */
  relaunch: boolean;
  args: string[];
}

export async function useInstance(
  request: { instance: string },
  deps: InstanceDeps,
): Promise<{ ok: true } & UseInstanceOutcome | { ok: false; error: string }> {
  const registry = await readRegistry(deps.registryPath);
  const record = findRecord(registry, request.instance);
  if (!record) return { ok: false, error: "unknown instance" };

  const target = instanceFromKey(record.instance);
  const isCurrent = record.instance === instanceKey(deps.currentInstance);

  await saveRecord({ ...record, lastUsedAt: Date.now() }, deps.registryPath);

  if (isCurrent) {
    return { ok: true, relaunch: false, args: [] };
  }

  // Two processes on one userData fight over LevelDB and the daemon profile.
  // Electron's own lock cannot be inspected from here, so the beacon decides.
  if (await deps.isRunning(userDataPathFor(target, deps.appDataPath))) {
    return { ok: false, error: "already-running" };
  }

  return { ok: true, relaunch: true, args: relaunchArgsFor(target) };
}

/** Switches that describe which instance to start; never inherited. */
const INSTANCE_SWITCH_PREFIXES = ["--instance=", "--server-url="] as const;

/**
 * Build the argument list for the next process. Chromium's own switches are
 * preserved — dropping them would silently change behaviour between launches —
 * while any previous instance selector is replaced.
 */
export function relaunchArgsFor(
  instance: string | null,
  inherited: readonly string[] = [],
): string[] {
  const kept = inherited.filter(
    (arg) => !INSTANCE_SWITCH_PREFIXES.some((prefix) => arg.startsWith(prefix)),
  );
  return instance ? [...kept, `--instance=${instance}`] : kept;
}

export async function removeInstance(
  request: RemoveInstanceRequest,
  deps: InstanceDeps & { removeDir: (path: string) => Promise<void> },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const registry = await readRegistry(deps.registryPath);
  const record = findRecord(registry, request.instance);
  if (!record) return { ok: false, error: "unknown instance" };
  if (record.instance === instanceKey(deps.currentInstance)) {
    // Deleting the live directory would pull the LevelDB out from under this
    // window; the user has to switch instances first.
    return { ok: false, error: "current-instance" };
  }

  const target = instanceFromKey(record.instance);
  const path = userDataPathFor(target, deps.appDataPath);
  if (request.deleteData) {
    if (await deps.isRunning(path)) return { ok: false, error: "already-running" };
    await deps.removeDir(path);
  }
  await deleteRecord(record.instance, deps.registryPath);
  return { ok: true };
}

/**
 * Called by the renderer once a verification code has been accepted. The
 * email/name come from the JWT payload, so the picker can label this instance
 * without ever reading another directory's LevelDB.
 */
export async function recordLogin(
  payload: { email: string | null; name: string | null },
  deps: Pick<InstanceDeps, "registryPath" | "currentInstance"> & {
    apiUrl: string;
  },
): Promise<void> {
  const key = instanceKey(deps.currentInstance);
  const registry = await readRegistry(deps.registryPath);
  const existing = findRecord(registry, key);
  const record: InstanceRecord = {
    instance: key,
    apiUrl: deps.apiUrl,
    email: payload.email ?? existing?.email ?? null,
    name: payload.name ?? existing?.name ?? null,
    lastUsedAt: Date.now(),
    pending: false,
    unreachable: false,
  };
  await writeRegistry(upsertRecord(registry, record), deps.registryPath);
}

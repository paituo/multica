/**
 * Shape of the server picker's data, shared by main, preload, and renderer.
 *
 * Types only — no runtime imports — so this module can be pulled into any of
 * the three bundles without dragging Electron along.
 */

export interface InstanceView {
  /** Registry key: `default` for the hosted service, else the instance name. */
  instance: string;
  /** What the picker shows: account label when known, else the host. */
  label: string;
  apiUrl: string;
  email: string | null;
  name: string | null;
  lastUsedAt: number;
  /** Added but never signed in. */
  pending: boolean;
  /** Last health probe failed; login may still work. */
  unreachable: boolean;
  /** Another window owns this instance's userData right now. */
  running: boolean;
  /** The instance this process is running as. */
  current: boolean;
}

export interface AddInstanceRequest {
  apiUrl: string;
  instance?: string | null;
  skipProbe?: boolean;
}

export type AddInstanceResult =
  | { ok: true; instance: string; unreachable: boolean; reused: boolean }
  | { ok: false; error: string };

export type UseInstanceResult =
  | { ok: true; relaunch: boolean }
  | { ok: false; error: string };

export interface RemoveInstanceRequest {
  instance: string;
  deleteData?: boolean;
}

export type RemoveInstanceResult = { ok: true } | { ok: false; error: string };

export interface RecordLoginPayload {
  email: string | null;
  name: string | null;
}

export interface CurrentInstanceInfo {
  instance: string;
  name: string;
}

export interface InstancesAPI {
  list: () => Promise<InstanceView[]>;
  add: (request: AddInstanceRequest) => Promise<AddInstanceResult>;
  remove: (request: RemoveInstanceRequest) => Promise<RemoveInstanceResult>;
  use: (request: { instance: string }) => Promise<UseInstanceResult>;
  recordLogin: (payload: RecordLoginPayload) => Promise<void>;
  current: () => CurrentInstanceInfo;
}

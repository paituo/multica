/**
 * Cross-platform replacement for `ActionSheetIOS`.
 *
 * iOS: forwards straight to `ActionSheetIOS.showActionSheetWithOptions` with
 * the caller's arguments untouched — every existing call site keeps its exact
 * native behaviour (native sheet, native cancel/destructive styling, native
 * title placement, native nesting rules).
 *
 * Android (and web): `ActionSheetIOS` does not exist. Its TurboModule
 * (`ActionSheetManager`) resolves to `null` on Android and
 * `TurboModuleRegistry.getEnforcing` throws, so any long-press menu crashes.
 * `Alert.alert` is not a substitute either — Android's AlertDialog supports at
 * most three buttons, while our menus reach eight. So we render our own bottom
 * sheet from a single host mounted in `app/_layout.tsx`, driven by the tiny
 * store below. Callers never see the difference: same config shape, same
 * `(index) => void` callback, same index semantics (including
 * `cancelButtonIndex` / `destructiveButtonIndex`).
 *
 * The host is mounted once; this module holds no React state itself so it can
 * be called from callbacks, event handlers, and non-component code alike.
 */
import { ActionSheetIOS, Platform } from "react-native";

export type ActionSheetConfig = {
  options: string[];
  cancelButtonIndex?: number;
  destructiveButtonIndex?: number;
  title?: string;
};

export type ActionSheetRequest = ActionSheetConfig & {
  /** Monotonic id so the host can distinguish consecutive requests. */
  id: number;
  onSelect: (index: number) => void;
};

type Listener = (request: ActionSheetRequest | null) => void;

let current: ActionSheetRequest | null = null;
let seq = 0;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener(current);
}

/** Subscribe for the host component. Returns the unsubscribe function. */
export function subscribeActionSheet(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Snapshot getter for `useSyncExternalStore`. */
export function getActionSheetSnapshot(): ActionSheetRequest | null {
  return current;
}

/** Close whatever sheet is open (used by the host on overlay tap / back). */
export function dismissActionSheet(): void {
  if (!current) return;
  current = null;
  emit();
}

/**
 * Drop-in replacement for `ActionSheetIOS.showActionSheetWithOptions`.
 *
 * The callback receives the selected index, exactly as the native API does.
 * Dismissing without a choice invokes it with `cancelButtonIndex` when that is
 * a valid index.
 */
export function showActionSheet(
  config: ActionSheetConfig,
  onSelect: (index: number) => void,
): void {
  if (Platform.OS === "ios") {
    // Untouched passthrough — iOS behaviour must not change in any way.
    ActionSheetIOS.showActionSheetWithOptions(config, onSelect);
    return;
  }

  current = { ...config, id: ++seq, onSelect };
  emit();
}

/**
 * Invoke the pending callback as a cancel, then hide. Shared by the host's
 * overlay press, back-button handler, and the cancel row itself.
 */
export function cancelActionSheet(request: ActionSheetRequest): void {
  const { cancelButtonIndex, onSelect } = request;
  dismissActionSheet();
  if (
    typeof cancelButtonIndex === "number" &&
    cancelButtonIndex >= 0 &&
    cancelButtonIndex < request.options.length
  ) {
    onSelect(cancelButtonIndex);
  }
}

/** Select a row: hide first so re-entrant `showActionSheet` calls (nested
 *  sheets) land cleanly on top of an already-dismissed parent. */
export function selectActionSheetRow(
  request: ActionSheetRequest,
  index: number,
): void {
  dismissActionSheet();
  request.onSelect(index);
}

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: "android" as string }));
const nativeShow = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return platform.os;
    },
  },
  ActionSheetIOS: { showActionSheetWithOptions: nativeShow },
}));

async function loadModule() {
  vi.resetModules();
  return import("@/lib/action-sheet");
}

describe("showActionSheet", () => {
  beforeEach(() => {
    platform.os = "android";
    nativeShow.mockClear();
  });

  it("forwards config and callback untouched on iOS", async () => {
    platform.os = "ios";
    const mod = await loadModule();
    const config = {
      options: ["Copy", "Delete", "Cancel"],
      cancelButtonIndex: 2,
      destructiveButtonIndex: 1,
      title: "MUL-1",
    };
    const onSelect = vi.fn();

    mod.showActionSheet(config, onSelect);

    expect(nativeShow).toHaveBeenCalledExactlyOnceWith(config, onSelect);
    // iOS must never engage the JS store.
    expect(mod.getActionSheetSnapshot()).toBeNull();
  });

  it("queues a request for the host on Android instead of touching the native module", async () => {
    const mod = await loadModule();
    const seen: Array<string | null> = [];
    const unsubscribe = mod.subscribeActionSheet((req) =>
      seen.push(req ? req.options.join(",") : null),
    );

    mod.showActionSheet({ options: ["A", "B", "Cancel"], cancelButtonIndex: 2 }, () => {});

    expect(nativeShow).not.toHaveBeenCalled();
    expect(mod.getActionSheetSnapshot()?.options).toEqual(["A", "B", "Cancel"]);
    expect(seen).toEqual(["A,B,Cancel"]);
    unsubscribe();
  });

  it("dismisses before invoking, so a nested sheet starts from a clean state", async () => {
    const mod = await loadModule();
    const onSelect = vi.fn(() => {
      // Mirrors comment-context-menu presenting the reaction sheet from the
      // parent's completion callback.
      expect(mod.getActionSheetSnapshot()).toBeNull();
    });

    mod.showActionSheet({ options: ["Reply", "Cancel"], cancelButtonIndex: 1 }, onSelect);
    const request = mod.getActionSheetSnapshot()!;
    mod.selectActionSheetRow(request, 0);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(0);
    expect(mod.getActionSheetSnapshot()).toBeNull();
  });

  it("maps overlay dismissal to cancelButtonIndex", async () => {
    const mod = await loadModule();
    const onSelect = vi.fn();
    mod.showActionSheet(
      { options: ["Pin", "Edit", "Cancel"], cancelButtonIndex: 2 },
      onSelect,
    );
    const request = mod.getActionSheetSnapshot()!;

    mod.cancelActionSheet(request);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(2);
    expect(mod.getActionSheetSnapshot()).toBeNull();
  });

  it("does not invoke the callback when there is no valid cancel index", async () => {
    const mod = await loadModule();
    const onSelect = vi.fn();
    mod.showActionSheet({ options: ["A", "B"] }, onSelect);

    mod.cancelActionSheet(mod.getActionSheetSnapshot()!);

    expect(onSelect).not.toHaveBeenCalled();
    expect(mod.getActionSheetSnapshot()).toBeNull();
  });

  it("preserves the caller's index even when cancel sits in the middle", async () => {
    const mod = await loadModule();
    const onSelect = vi.fn();
    mod.showActionSheet(
      { options: ["Cancel", "Mark all read", "Archive all"], cancelButtonIndex: 0 },
      onSelect,
    );
    const request = mod.getActionSheetSnapshot()!;

    mod.selectActionSheetRow(request, 2);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(2);
  });
});

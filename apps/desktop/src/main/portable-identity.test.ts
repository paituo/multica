// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  CANARY_APP_NAME,
  PREVIEW_APP_NAME,
  STABLE_APP_NAME,
  isPortableBuild,
  markPortableBuild,
  resolveAppIdentity,
} from "./portable-identity";

const APPDATA = "C:\\Users\\tester\\AppData\\Roaming";

describe("resolveAppIdentity", () => {
  it("leaves the stable build on Electron's default userData", () => {
    const identity = resolveAppIdentity({
      isDev: false,
      portable: false,
      appDataPath: APPDATA,
    });
    expect(identity.name).toBe(STABLE_APP_NAME);
    // null — not a joined path — so `app.setPath` is skipped entirely and the
    // installed client keeps its own directory untouched.
    expect(identity.userDataPath).toBeNull();
    expect(identity.portable).toBe(false);
    expect(identity.appUserModelId).toBe("ai.multica.desktop");
  });

  it("gives the preview build its own userData beside the stable one", () => {
    const identity = resolveAppIdentity({
      isDev: false,
      portable: true,
      appDataPath: APPDATA,
    });
    expect(identity.name).toBe(PREVIEW_APP_NAME);
    expect(identity.userDataPath).toBe(`${APPDATA}\\${PREVIEW_APP_NAME}`);
    expect(identity.userDataPath).not.toBe(`${APPDATA}\\${STABLE_APP_NAME}`);
    expect(identity.portable).toBe(true);
    expect(identity.appUserModelId).toBe("ai.multica.desktop.preview");
  });

  it("keeps the canary name and path for dev runs", () => {
    const identity = resolveAppIdentity({
      isDev: true,
      portable: false,
      appDataPath: APPDATA,
    });
    expect(identity.name).toBe(CANARY_APP_NAME);
    expect(identity.userDataPath).toBe(`${APPDATA}\\${CANARY_APP_NAME}`);
    expect(identity.appUserModelId).toBe("ai.multica.desktop.dev");
  });

  it("appends DESKTOP_APP_SUFFIX so parallel worktrees get distinct locks", () => {
    const identity = resolveAppIdentity({
      isDev: true,
      portable: false,
      appDataPath: APPDATA,
      devSuffix: "feature-x",
    });
    expect(identity.name).toBe(`${CANARY_APP_NAME} feature-x`);
    expect(identity.userDataPath).toBe(
      `${APPDATA}\\${CANARY_APP_NAME} feature-x`,
    );
  });

  it("ignores an empty suffix rather than trailing a space", () => {
    const identity = resolveAppIdentity({
      isDev: true,
      portable: false,
      appDataPath: APPDATA,
      devSuffix: "",
    });
    expect(identity.name).toBe(CANARY_APP_NAME);
  });

  it("treats dev as more specific than portable", () => {
    // A dev run is never packaged, so the portable flag cannot apply — and
    // `pnpm dev` must keep landing in the canary directory.
    const identity = resolveAppIdentity({
      isDev: true,
      portable: true,
      appDataPath: APPDATA,
    });
    expect(identity.portable).toBe(false);
    expect(identity.name).toBe(CANARY_APP_NAME);
  });

  it("never returns two builds that share a userData path", () => {
    const paths = [
      resolveAppIdentity({ isDev: false, portable: false, appDataPath: APPDATA })
        .userDataPath ?? `${APPDATA}\\${STABLE_APP_NAME}`,
      resolveAppIdentity({ isDev: true, portable: false, appDataPath: APPDATA })
        .userDataPath,
      resolveAppIdentity({ isDev: false, portable: true, appDataPath: APPDATA })
        .userDataPath,
    ];
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe("isPortableBuild", () => {
  // Last on purpose: the flag is a one-way latch for the process lifetime
  // (index.ts sets it before any window exists), so nothing can flip it back.
  it("starts false and stays true once marked", () => {
    expect(isPortableBuild()).toBe(false);
    markPortableBuild();
    expect(isPortableBuild()).toBe(true);
    markPortableBuild();
    expect(isPortableBuild()).toBe(true);
  });
});

/**
 * Pins the Android native toolchain so a clean `expo prebuild` still produces an
 * APK that can launch. Without this pin, two independent version lines drift
 * apart and the app dies before any JS runs:
 *
 *   dlopen failed: cannot locate symbol "__cxa_init_primary_exception"
 *
 * The three lines involved:
 *
 *  1. NDK      — Expo's root-project plugin defaults to 27.1.12297006 and ships
 *                the matching `libc++_shared.so`.
 *  2. fbjni    — `hermes-android` (RN 0.86.3) pulls **0.8.1** transitively. That
 *                prebuilt `.so` is compiled against NDK r28 / libc++19, whose
 *                `__cxa_init_primary_exception` does not exist in 27.1's
 *                `libc++_shared.so`. The dynamic loader fails, so no JS-side
 *                workaround (try/catch, lazy import) can help.
 *  3. This file — pins NDK 27.1 **and** forces fbjni 0.7.0 (the version RN 0.86.3
 *                itself declares) so the pair stays consistent.
 *
 * Why a config plugin instead of editing `android/app/build.gradle` by hand:
 * `android/` is generated and gitignored. `expo prebuild --clean` deletes and
 * regenerates it, silently dropping the hand edit — the crash then comes back for
 * whoever builds next, with no trace in git. A plugin is re-applied on every
 * prebuild, so the pin lives in the source of truth instead of a build artifact.
 *
 * Provenance (2026-12-10/11): the crash was reproduced on a physical Redmi
 * 24117RK2CC (arm64, API 37) with `force fbjni 0.7.0` removing it; md5 of
 * `libfbjni.so` changed 16960124… → 551a26e0… and the app reached the login
 * screen. See docs/分析_Android适配盘点_20261210.md §十一 for the full chain.
 *
 * Upgrading: when Expo's default NDK moves to r28+, bump FBJNI_VERSION to 0.8.1
 * (or drop the `force` entirely) **and** set NDK_VERSION to the matching value.
 * The two constants must change together — that coupling is the whole point of
 * keeping them in one file.
 */
const { withAppBuildGradle, withProjectBuildGradle } = require("expo/config-plugins");

const NDK_VERSION = "27.1.12297006";
const FBJNI_VERSION = "0.7.0";

const MARKER = "@multica-toolchain-pin";

/**
 * `expo-root-project` defines `ext.ndkVersion` with Gradle's
 * `extra.setIfNotExist(...)`, so a value assigned earlier in the root build file
 * wins. Assigning it here (before `apply plugin: "expo-root-project"`) pins the
 * NDK without patching the plugin itself.
 */
function withPinnedNdk(config) {
  return withProjectBuildGradle(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (contents.includes(MARKER)) return cfg;

    const pin =
      `// ${MARKER}: keep in sync with plugins/with-android-toolchain-pin.js\n` +
      `// Assigned before "expo-root-project" is applied; that plugin uses\n` +
      `// extra.setIfNotExist, so this value wins over its default.\n` +
      `ext.ndkVersion = "${NDK_VERSION}"\n\n`;

    cfg.modResults.contents = pin + contents;
    return cfg;
  });
}

/**
 * Forces fbjni back to the version RN 0.86.3 declares. Anchor on a line that
 * starts with `dependencies {` so the block lands at project scope, outside every
 * other block, and is applied before dependency resolution.
 */
function withPinnedFbjni(config) {
  return withAppBuildGradle(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (contents.includes(MARKER)) return cfg;

    const block =
      `// ${MARKER} (see plugins/with-android-toolchain-pin.js)\n` +
      `// hermes-android pulls fbjni 0.8.1 (NDK r28 / libc++19); its prebuilt .so\n` +
      `// cannot resolve __cxa_init_primary_exception against NDK ${NDK_VERSION},\n` +
      `// so the app dies in the dynamic loader before JS starts.\n` +
      `configurations.all {\n` +
      `    resolutionStrategy {\n` +
      `        force 'com.facebook.fbjni:fbjni:${FBJNI_VERSION}'\n` +
      `    }\n` +
      `}\n\n`;

    if (!/^dependencies \{/m.test(contents)) {
      throw new Error(
        "[with-android-toolchain-pin] app/build.gradle has no `dependencies {` block; " +
          "the template changed shape and this plugin must be updated.",
      );
    }

    cfg.modResults.contents = contents.replace(/^dependencies \{/m, block + "dependencies {");
    return cfg;
  });
}

module.exports = (config) => {
  config = withPinnedNdk(config);
  config = withPinnedFbjni(config);
  return config;
};

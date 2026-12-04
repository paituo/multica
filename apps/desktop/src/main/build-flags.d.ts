// Build-time constants injected by electron.vite.config.ts (`main.define`).
//
// Declared here rather than in a shared .d.ts because only the main-process
// bundle gets them: the preload and renderer bundles are built by the same
// config and would type-check against a constant that is not defined for them.

/**
 * True only for a portable preview build, i.e. `electron-vite build` ran with
 * `MULTICA_PORTABLE_BUILD=1`. Always guarded with `typeof` at the use site so
 * a test runner (vitest) — which has no define step — can still evaluate the
 * module that reads it.
 */
declare const __MULTICA_PORTABLE__: boolean;

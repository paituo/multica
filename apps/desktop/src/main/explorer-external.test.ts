// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyExternal, isAllowedSource, readExternalFile, type GoRoots } from "./explorer-external";

/**
 * The external channel is the one place that reads an absolute path, so these
 * cases are the acceptance criteria for "it can never be used as a general
 * filesystem reader": three roots, realpath containment, source kinds only.
 *
 * Fixture layout mirrors the real one — a checkout, a toolchain and a module
 * cache, plus a sibling directory that must stay unreachable:
 *
 *   tmp/checkout/**       the task's own files
 *   tmp/goroot/src/fmt/   a stand-in for the standard library
 *   tmp/goroot/bin/       an executable that must be refused by extension
 *   tmp/modcache/.../     a third-party dependency
 *   tmp/secret/           never whitelisted
 */

let base: string;
let checkout: string;
let goroot: string;
let modcache: string;
let secret: string;
let roots: GoRoots;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "explorer-external-"));
  checkout = join(base, "checkout");
  goroot = join(base, "goroot");
  modcache = join(base, "modcache");
  secret = join(base, "secret");

  mkdirSync(join(checkout, "internal"), { recursive: true });
  mkdirSync(join(goroot, "src", "fmt"), { recursive: true });
  mkdirSync(join(goroot, "bin"), { recursive: true });
  mkdirSync(join(modcache, "example.com", "dep@v1.2.3"), { recursive: true });
  mkdirSync(secret, { recursive: true });

  writeFileSync(join(checkout, "internal", "task.go"), "package internal\n");
  writeFileSync(join(goroot, "src", "fmt", "print.go"), "package fmt\n\nfunc Println() {}\n");
  writeFileSync(join(goroot, "bin", "go.exe"), "MZ\x00\x00binary");
  writeFileSync(join(modcache, "example.com", "dep@v1.2.3", "go.mod"), "module example.com/dep\n");
  writeFileSync(join(secret, "id_rsa"), "PRIVATE\n");

  roots = { goroot, modcache };
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const repoRoots = () => [checkout];

describe("classifyExternal", () => {
  it("reports the standard library as stdlib", async () => {
    const home = await classifyExternal(join(goroot, "src", "fmt", "print.go"), repoRoots(), roots);
    expect(home).toMatchObject({ origin: "stdlib" });
  });

  it("reports a module file as module", async () => {
    const home = await classifyExternal(
      join(modcache, "example.com", "dep@v1.2.3", "go.mod"),
      repoRoots(),
      roots,
    );
    expect(home).toMatchObject({ origin: "module" });
  });

  it("reports the checkout as worktree — it wins over the Go roots", async () => {
    const home = await classifyExternal(join(checkout, "internal", "task.go"), repoRoots(), roots);
    expect(home).toMatchObject({ origin: "worktree" });
  });

  it("refuses a path outside all three roots", async () => {
    expect(await classifyExternal(join(secret, "id_rsa"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("refuses a traversal that escapes the checkout", async () => {
    expect(
      await classifyExternal(join(checkout, "..", "secret", "id_rsa"), repoRoots(), roots),
    ).toEqual({ ok: false, reason: "outside-root" });
  });

  it("refuses a sibling directory that shares the root prefix", async () => {
    const sibling = mkdtempSync(join(base, "goroot-evil"));
    writeFileSync(join(sibling, "x.go"), "package x\n");
    expect(await classifyExternal(join(sibling, "x.go"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("refuses a relative path, a NUL and a non-string", async () => {
    expect(await classifyExternal("src/fmt/print.go", repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
    expect(await classifyExternal(`a\0b`, repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
    expect(await classifyExternal(42, repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("refuses a missing file, because there is nothing to read", async () => {
    expect(await classifyExternal(join(goroot, "src", "fmt", "gone.go"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("refuses a symlink that resolves out of a whitelisted root", async () => {
    const link = join(goroot, "src", "escape");
    try {
      symlinkSync(secret, link, "junction");
    } catch {
      return; // Junction creation needs privileges on Windows; skip when denied.
    }
    expect(await classifyExternal(join(link, "id_rsa"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "outside-root",
    });
  });

  it("treats an absent Go root as 'not whitelisted' rather than as a wildcard", async () => {
    expect(
      await classifyExternal(join(goroot, "src", "fmt", "print.go"), repoRoots(), {
        goroot: null,
        modcache: null,
      }),
    ).toEqual({ ok: false, reason: "outside-root" });
  });
});

describe("isAllowedSource", () => {
  it("accepts the kinds a symbol jump lands on", () => {
    for (const path of ["a.go", "a.s", "a.h", "go.mod", "go.sum", "README.md"]) {
      expect(isAllowedSource(path), path).toBe(true);
    }
  });

  it("refuses executables, images and extension-less files", () => {
    for (const path of ["go.exe", "logo.png", "LICENSE", "archive.zip"]) {
      expect(isAllowedSource(path), path).toBe(false);
    }
  });
});

describe("readExternalFile", () => {
  it("returns the text and the origin of a standard library file", async () => {
    const result = await readExternalFile(join(goroot, "src", "fmt", "print.go"), repoRoots(), roots);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.origin).toBe("stdlib");
    expect(result.file.path).toBe(join(goroot, "src", "fmt", "print.go"));
    expect(result.file.content).toMatchObject({ kind: "text", text: "package fmt\n\nfunc Println() {}\n" });
  });

  it("denies an executable inside a whitelisted root", async () => {
    expect(await readExternalFile(join(goroot, "bin", "go.exe"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "denied",
      message: join(goroot, "bin", "go.exe"),
    });
  });

  it("reports a binary that passed the extension check as binary, not as text", async () => {
    const sneaky = join(goroot, "src", "embedded.go");
    writeFileSync(sneaky, Buffer.from([0x70, 0x00, 0x61, 0x63]));
    const result = await readExternalFile(sneaky, repoRoots(), roots);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.content.kind).toBe("binary");
  });

  it("reports a file over the ceiling as too-large instead of failing", async () => {
    const big = join(modcache, "example.com", "dep@v1.2.3", "huge.go");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    const result = await readExternalFile(big, repoRoots(), roots);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.content).toMatchObject({ kind: "too-large" });
  });

  it("reports a directory as not-found rather than as a denied extension", async () => {
    expect(await readExternalFile(join(goroot, "src", "fmt"), repoRoots(), roots)).toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});

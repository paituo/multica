// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  childPath,
  createEntry,
  entryNameProblem,
  normaliseNewPath,
  parentPath,
  renameEntry,
  withPreservedEol,
  writeTextFile,
} from "./explorer-write";

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "explorer-write-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("entryNameProblem", () => {
  it("accepts ordinary names, dots inside them included", () => {
    for (const name of ["a.md", "main.go", "a.b.c", "Makefile", "üñî.txt"]) {
      expect(entryNameProblem(name)).toBeNull();
    }
  });

  it("refuses a name that is only dots or empty", () => {
    expect(entryNameProblem("")).toBe("empty");
    expect(entryNameProblem(".")).toBe("dot");
    expect(entryNameProblem("..")).toBe("dot");
  });

  it("refuses separators instead of silently creating two directories", () => {
    expect(entryNameProblem("a/b")).toBe("separator");
    expect(entryNameProblem("a\\b")).toBe("separator");
  });

  it("refuses names Windows would silently rewrite", () => {
    // A trailing dot/space is stripped by the Win32 layer, so the entry would
    // land under a different name than the reader typed.
    expect(entryNameProblem("a.")).toBe("dot");
    expect(entryNameProblem("a ")).toBe("dot");
    expect(entryNameProblem("CON")).toBe("device");
    expect(entryNameProblem("nul.txt")).toBe("device");
    expect(entryNameProblem("COM1")).toBe("device");
  });

  it("refuses control characters and over-long names", () => {
    expect(entryNameProblem("a\u0000b")).toBe("control");
    expect(entryNameProblem("a\tb")).toBe("control");
    expect(entryNameProblem("a".repeat(256))).toBe("too-long");
    expect(entryNameProblem("a".repeat(255))).toBeNull();
  });

  it("refuses the characters NTFS cannot hold, colon included", () => {
    // `C:notes.txt` is an alternate data stream on Windows: written, but not
    // visible in Explorer, which would look like the write silently vanished.
    expect(entryNameProblem("C:notes.txt")).toBe("illegal");
    expect(entryNameProblem("a|b")).toBe("illegal");
    expect(entryNameProblem("a?b")).toBe("illegal");
    expect(entryNameProblem('a"b')).toBe("illegal");
  });
});

describe("normaliseNewPath", () => {
  it("cleans duplicate and backslash separators", () => {
    expect(normaliseNewPath("src//a\\b.ts")).toBe("src/a/b.ts");
    expect(normaliseNewPath("./src/a.ts")).toBe("src/a.ts");
  });

  it("keeps a single segment as-is", () => {
    expect(normaliseNewPath("a.md")).toBe("a.md");
  });

  it("keeps `..` for the containment check to refuse as outside-root", () => {
    // Rejecting it here instead would report "your file name is wrong" for a
    // path that actually climbed out of the task directory.
    expect(normaliseNewPath("../a.md")).toBe("../a.md");
    expect(normaliseNewPath("./src/a.ts")).toBe("src/a.ts");
  });

  it("refuses absolute paths and any bad segment", () => {
    expect(normaliseNewPath("C:/a.md")).toBeNull();
    expect(normaliseNewPath("C:a.md")).toBeNull();
    expect(normaliseNewPath("src/CON")).toBeNull();
    expect(normaliseNewPath("")).toBeNull();
    expect(normaliseNewPath(42)).toBeNull();
  });
});

describe("childPath / parentPath", () => {
  it("joins without a leading slash at the root", () => {
    expect(childPath("", "a.md")).toBe("a.md");
    expect(childPath("src", "a.md")).toBe("src/a.md");
  });

  it("splits a top-level path into an empty parent", () => {
    expect(parentPath("a.md")).toBe("");
    expect(parentPath("src/a.md")).toBe("src");
    expect(parentPath("a/b/c.md")).toBe("a/b");
  });
});

describe("withPreservedEol", () => {
  it("keeps CRLF when the new text is LF-only", () => {
    expect(withPreservedEol("a\r\nb\r\n", "a\nc\n")).toBe("a\r\nc\r\n");
  });

  it("keeps LF when the new text is CRLF-only", () => {
    expect(withPreservedEol("a\nb\n", "a\r\nc\r\n")).toBe("a\r\nc\r\n");
  });

  it("leaves a matching or mixed text alone", () => {
    expect(withPreservedEol("a\r\nb\r\n", "a\r\nc\r\n")).toBe("a\r\nc\r\n");
    expect(withPreservedEol("a\nb\n", "a\nc\n")).toBe("a\nc\n");
    // A file that already mixes both styles is not something to "fix" here.
    expect(withPreservedEol("a\r\nb\n", "x\ny\n")).toBe("x\ny\n");
  });

  it("does not touch an empty side", () => {
    expect(withPreservedEol("", "a\n")).toBe("a\n");
    expect(withPreservedEol("a\r\n", "")).toBe("");
  });
});

describe("writeTextFile", () => {
  it("creates a missing file", async () => {
    const target = join(root, "fresh.txt");
    const result = await writeTextFile(target, "hello\n");
    expect(result).toMatchObject({ ok: true, bytes: 6 });
    expect(readFileSync(target, "utf8")).toBe("hello\n");
  });

  it("preserves the file's CRLF when handed LF-only text", async () => {
    const target = join(root, "crlf.txt");
    writeFileSync(target, "one\r\ntwo\r\n");
    await writeTextFile(target, "one\nthree\n");
    expect(readFileSync(target, "utf8")).toBe("one\r\nthree\r\n");
  });

  it("refuses to write over a directory", async () => {
    const target = join(root, "a-directory");
    await createEntry(target, "directory");
    const result = await writeTextFile(target, "x");
    expect(result).toMatchObject({ ok: false, reason: "not-found" });
  });
});

describe("createEntry", () => {
  it("creates a file and reports an existing name instead of clobbering it", async () => {
    const target = join(root, "made.txt");
    expect(await createEntry(target, "file")).toEqual({ ok: true });
    writeFileSync(target, "keep me");
    expect(await createEntry(target, "file")).toEqual({ ok: false, reason: "exists" });
    expect(readFileSync(target, "utf8")).toBe("keep me");
  });

  it("creates a directory and refuses a duplicate", async () => {
    const target = join(root, "made-dir");
    expect(await createEntry(target, "directory")).toEqual({ ok: true });
    expect(statSync(target).isDirectory()).toBe(true);
    expect(await createEntry(target, "directory")).toEqual({ ok: false, reason: "exists" });
  });

  it("reports a missing parent rather than a generic failure", async () => {
    expect(await createEntry(join(root, "nope", "a.txt"), "file")).toEqual({
      ok: false,
      reason: "not-found",
      message: "parent-missing",
    });
  });
});

describe("renameEntry", () => {
  it("renames inside one directory", async () => {
    const from = join(root, "before.txt");
    const to = join(root, "after.txt");
    writeFileSync(from, "x");
    expect(await renameEntry(from, to)).toEqual({ ok: true });
    expect(readFileSync(to, "utf8")).toBe("x");
  });

  it("moves across directories, creating the destination directory", async () => {
    const from = join(root, "loose.txt");
    const to = join(root, "moved", "deeper", "loose.txt");
    writeFileSync(from, "y");
    expect(await renameEntry(from, to)).toEqual({ ok: true });
    expect(readFileSync(to, "utf8")).toBe("y");
  });

  it("refuses to overwrite an existing entry", async () => {
    const from = join(root, "source.txt");
    const to = join(root, "taken.txt");
    writeFileSync(from, "source");
    writeFileSync(to, "taken");
    expect(await renameEntry(from, to)).toEqual({ ok: false, reason: "exists" });
    expect(readFileSync(to, "utf8")).toBe("taken");
  });

  it("reports a missing source", async () => {
    expect(await renameEntry(join(root, "ghost.txt"), join(root, "ghost2.txt"))).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("treats a rename onto itself as a no-op rather than an overwrite", async () => {
    const target = join(root, "same.txt");
    writeFileSync(target, "z");
    expect(await renameEntry(target, target)).toEqual({ ok: true });
    expect(readFileSync(target, "utf8")).toBe("z");
  });
});

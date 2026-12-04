import { describe, expect, it } from "vitest";
import {
  applyTextEdits,
  applyWorkspaceEditToDisk,
  fileEdits,
  relativeFromUri,
  unsupportedOperations,
  type LspTextEdit,
  type WorkspaceIo,
} from "./workspace-edit";

/** `range` shorthand: one line, from `from` to `to`, zero-based. */
function edit(
  line: number,
  from: number,
  to: number,
  newText: string,
  endLine = line,
): LspTextEdit {
  return { range: { start: { line, character: from }, end: { line: endLine, character: to } }, newText };
}

describe("applyTextEdits", () => {
  it("replaces inside one line", () => {
    expect(applyTextEdits("let foo = 1;\n", [edit(0, 4, 7, "bar")])).toBe("let bar = 1;\n");
  });

  it("inserts at a position without deleting anything", () => {
    expect(applyTextEdits("const a = 1;\n", [edit(0, 0, 0, "// note\n")])).toBe("// note\nconst a = 1;\n");
  });

  it("handles a multi-line replacement", () => {
    const text = "one\ntwo\nthree\n";
    // Replace everything from line 0 col 0 to line 1 col 3 ("one\ntwo") with "X".
    expect(applyTextEdits(text, [edit(0, 0, 3, "X", 1)])).toBe("X\nthree\n");
  });

  it("applies later edits first so earlier ranges stay valid", () => {
    // Both edits are stated against the original text; applying the first one
    // first would shift the second and mangle the line.
    const text = "aa bb cc\n";
    expect(
      applyTextEdits(text, [edit(0, 0, 2, "AA"), edit(0, 6, 8, "CC")]),
    ).toBe("AA bb CC\n");
  });

  it("does not require the edits to arrive sorted", () => {
    const text = "aa bb cc\n";
    expect(
      applyTextEdits(text, [edit(0, 6, 8, "CC"), edit(0, 0, 2, "AA")]),
    ).toBe("AA bb CC\n");
  });

  it("counts columns in UTF-16 units, like the protocol does", () => {
    // The emoji is two units wide; `character: 2` is right after it.
    const text = "😀 foo\n";
    expect(applyTextEdits(text, [edit(0, 3, 6, "bar")])).toBe("😀 bar\n");
  });

  it("leaves the CR of a CRLF file outside the line", () => {
    const text = "one\r\ntwo\r\n";
    // `character: 3` is the end of "one", before the \r.
    expect(applyTextEdits(text, [edit(0, 3, 3, "!")])).toBe("one!\r\ntwo\r\n");
  });

  it("clamps a stale range instead of throwing", () => {
    // A line that no longer exists: the edit lands at the end of the file.
    const text = "only\n";
    expect(applyTextEdits(text, [edit(9, 0, 0, "tail")])).toBe("only\ntail");
  });

  it("returns the text unchanged for an empty edit list", () => {
    expect(applyTextEdits("keep\n", [])).toBe("keep\n");
  });
});

describe("fileEdits", () => {
  it("reads the `changes` shape", () => {
    const files = fileEdits({
      changes: {
        "file:///r/a.go": [edit(0, 0, 1, "x")],
        "file:///r/b.go": [edit(1, 0, 1, "y")],
      },
    });
    expect(files.map((file) => file.uri)).toEqual(["file:///r/a.go", "file:///r/b.go"]);
    expect(files[0]?.edits).toHaveLength(1);
  });

  it("reads the `documentChanges` shape", () => {
    const files = fileEdits({
      documentChanges: [{ textDocument: { uri: "file:///r/a.go" }, edits: [edit(0, 0, 1, "x")] }],
    });
    expect(files).toEqual([{ uri: "file:///r/a.go", edits: [edit(0, 0, 1, "x")] }]);
  });

  it("merges a file that appears in both shapes instead of dropping one", () => {
    const files = fileEdits({
      changes: { "file:///r/a.go": [edit(0, 0, 1, "x")] },
      documentChanges: [{ textDocument: { uri: "file:///r/a.go" }, edits: [edit(1, 0, 1, "y")] }],
    });
    expect(files).toHaveLength(1);
    expect(files[0]?.edits).toHaveLength(2);
  });

  it("ignores malformed edits rather than applying half of them", () => {
    // A server is allowed to send garbage; the cast is how the test says
    // "this is what a malformed `range` looks like at runtime".
    const malformed = { range: { start: { line: 0, character: 0 } }, newText: "x" } as unknown as LspTextEdit;
    const files = fileEdits({
      changes: {
        "file:///r/a.go": [malformed, edit(0, 0, 1, "y")],
      },
    });
    expect(files[0]?.edits).toEqual([edit(0, 0, 1, "y")]);
  });

  it("answers nothing for a null edit", () => {
    expect(fileEdits(null)).toEqual([]);
    expect(fileEdits(undefined)).toEqual([]);
  });
});

describe("unsupportedOperations", () => {
  it("names the file operations this window cannot perform", () => {
    expect(
      unsupportedOperations({
        documentChanges: [
          { kind: "create", uri: "file:///r/new.go" },
          { kind: "rename", oldUri: "file:///r/a.go", newUri: "file:///r/b.go" },
          { textDocument: { uri: "file:///r/a.go" }, edits: [edit(0, 0, 1, "x")] },
        ],
      }),
    ).toEqual(["create", "rename"]);
  });

  it("answers nothing when every change is a text edit", () => {
    expect(unsupportedOperations({ changes: { "file:///r/a.go": [edit(0, 0, 1, "x")] } })).toEqual(
      [],
    );
  });
});

describe("relativeFromUri", () => {
  const root = "file:///worktree";

  it("returns the path inside the root, decoded", () => {
    expect(relativeFromUri("file:///worktree/src/a.go", root)).toBe("src/a.go");
    // A space arrives percent-encoded, which would otherwise be a literal `%20`
    // in a path the tree cannot match.
    expect(relativeFromUri("file:///worktree/a%20b.go", root)).toBe("a b.go");
  });

  it("refuses a file outside the root", () => {
    expect(relativeFromUri("file:///elsewhere/a.go", root)).toBeNull();
    // A sibling whose name merely starts with the root's.
    expect(relativeFromUri("file:///worktree-other/a.go", root)).toBeNull();
  });

  it("accepts a Windows-shaped URI", () => {
    expect(relativeFromUri("file:///d%3A/work/src/a.go", "file:///d%3A/work")).toBe("src/a.go");
  });

  it("answers nothing for the root itself", () => {
    expect(relativeFromUri(root, root)).toBeNull();
  });
});

describe("applyWorkspaceEditToDisk", () => {
  const root = "file:///worktree";

  /** A memory filesystem that records what was written, in order. */
  function memoFs(files: Record<string, string>) {
    const written: Array<{ path: string; text: string }> = [];
    const io: WorkspaceIo & { written: typeof written } = {
      written,
      read: async (path) => files[path] ?? null,
      write: async (path, text) => {
        written.push({ path, text });
        files[path] = text;
        return { ok: true };
      },
    };
    return io;
  }

  it("writes a single-file rename and reports the path", async () => {
    const io = memoFs({ "src/a.go": "var foo = 1\n" });
    const outcome = await applyWorkspaceEditToDisk(
      { changes: { "file:///worktree/src/a.go": [edit(0, 4, 7, "bar")] } },
      io,
      root,
    );
    expect(outcome).toEqual({ kind: "applied", written: ["src/a.go"], outside: [], unsupported: [] });
    expect(io.written).toEqual([{ path: "src/a.go", text: "var bar = 1\n" }]);
  });

  it("applies a rename across several files", async () => {
    const io = memoFs({ "a.go": "foo\n", "b.go": "foo\n" });
    await applyWorkspaceEditToDisk(
      {
        changes: {
          "file:///worktree/a.go": [edit(0, 0, 3, "bar")],
          "file:///worktree/b.go": [edit(0, 0, 3, "bar")],
        },
      },
      io,
      root,
    );
    expect(io.written.map((entry) => entry.path).sort()).toEqual(["a.go", "b.go"]);
  });

  it("skips a file outside the root instead of refusing the whole edit", async () => {
    // gopls happily reaches into the module cache; the part inside the task is
    // still what the reader asked for.
    const io = memoFs({ "a.go": "foo\n" });
    const outcome = await applyWorkspaceEditToDisk(
      {
        changes: {
          "file:///worktree/a.go": [edit(0, 0, 3, "bar")],
          "file:///cache/mod/x.go": [edit(0, 0, 3, "bar")],
        },
      },
      io,
      root,
    );
    expect(outcome.kind).toBe("applied");
    expect(outcome.kind === "applied" && outcome.written).toEqual(["a.go"]);
    expect(io.written.map((entry) => entry.path)).toEqual(["a.go"]);
  });

  it("does not rewrite a file the edit leaves unchanged", async () => {
    // Renaming to the same name must not touch the mtime — with autocrlf a
    // needless rewrite shows up as a changed file in the commit.
    const io = memoFs({ "a.go": "foo\n" });
    const outcome = await applyWorkspaceEditToDisk(
      { changes: { "file:///worktree/a.go": [edit(0, 0, 3, "foo")] } },
      io,
      root,
    );
    expect(outcome).toEqual({ kind: "nothing", unsupported: [] });
    expect(io.written).toEqual([]);
  });

  it("skips a file that is missing or is not text", async () => {
    const io = memoFs({});
    const outcome = await applyWorkspaceEditToDisk(
      { changes: { "file:///worktree/gone.go": [edit(0, 0, 0, "x")] } },
      io,
      root,
    );
    expect(outcome).toEqual({ kind: "nothing", unsupported: [] });
    expect(io.written).toEqual([]);
  });

  it("stops at the first write failure and keeps what was already written", async () => {
    const files: Record<string, string> = { "a.go": "aaa\n", "b.go": "bbb\n" };
    const io: WorkspaceIo = {
      read: async (path) => files[path] ?? null,
      write: async (path) => (path === "b.go" ? { ok: false, reason: "outside-root" } : { ok: true }),
    };
    const outcome = await applyWorkspaceEditToDisk(
      {
        changes: {
          "file:///worktree/a.go": [edit(0, 0, 1, "z")],
          "file:///worktree/b.go": [edit(0, 0, 1, "z")],
        },
      },
      io,
      root,
    );
    expect(outcome).toEqual({
      kind: "failed",
      path: "b.go",
      reason: "outside-root",
      written: ["a.go"],
    });
  });

  it("reports create/rename/delete operations it cannot perform", async () => {
    const io = memoFs({ "a.go": "foo\n" });
    const outcome = await applyWorkspaceEditToDisk(
      {
        documentChanges: [
          { kind: "create", uri: "file:///worktree/new.go" },
          { textDocument: { uri: "file:///worktree/a.go" }, edits: [edit(0, 0, 3, "bar")] },
        ],
      },
      io,
      root,
    );
    expect(outcome).toEqual({
      kind: "applied",
      written: ["a.go"],
      outside: [],
      unsupported: ["create"],
    });
  });

  it("answers nothing for an edit that carries no text changes", async () => {
    expect(await applyWorkspaceEditToDisk(null, memoFs({}), root)).toEqual({
      kind: "nothing",
      unsupported: [],
    });
    expect(
      await applyWorkspaceEditToDisk(
        { documentChanges: [{ kind: "delete", uri: "file:///worktree/a.go" }] },
        memoFs({}),
        root,
      ),
    ).toEqual({ kind: "nothing", unsupported: ["delete"] });
  });
});

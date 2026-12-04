import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRipgrepArgs, RipgrepJsonParser, resolveRipgrepBinary, unpackedBinaryPath } from "./ripgrep";

/**
 * The ripgrep backend's decisions, tested without the binary.
 *
 * The shapes below were taken from `ripgrep 15.1.0` (`rg --json foo`), not from
 * the docs. Two facts that came out of running it matter here and are easy to
 * get wrong from a summary: a file **without** a match emits no `begin`/`end`
 * at all (so a live "files searched" count is impossible — it comes from the
 * closing `summary`), and `lines.text` carries the file's own line ending.
 */

const LIMITS = { maxFiles: 200, maxMatches: 2_000, maxMatchesPerFile: 200 };

function parser(limits: Partial<typeof LIMITS> = {}): RipgrepJsonParser {
  return new RipgrepJsonParser({ ...LIMITS, ...limits });
}

/**
 * Feed a whole stream and collect every hit.
 *
 * `push` returns the files it closed and `finish` returns whatever is still
 * open, so a caller accumulates — spelling that out here keeps each test from
 * repeating it and makes the two-part contract visible.
 */
function run(stream: RipgrepJsonParser, ...chunks: string[]): ReturnType<RipgrepJsonParser["finish"]> {
  const hits = chunks.flatMap((chunk) => stream.push(chunk));
  return [...hits, ...stream.finish()];
}

/** One NDJSON event, built with `JSON.stringify` so quoting is never guessed. */
function event(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function matchEvent(
  path: string,
  text: string,
  line: number,
  submatches: ReadonlyArray<readonly [number, number]>,
): string {
  return event({
    type: "match",
    data: {
      path: { text: path },
      lines: { text },
      line_number: line,
      submatches: submatches.map(([start, end]) => ({ start, end })),
    },
  });
}

function endEvent(path: string, searches = 1): string {
  return event({ type: "end", data: { path: { text: path }, stats: { searches } } });
}

/**
 * One line byte-for-byte as ripgrep printed it, including the escaped `\n`
 * inside `lines.text` — a raw newline there would be invalid JSON, and getting
 * that wrong is exactly the bug this fixture exists to catch.
 */
const CAPTURED_MATCH =
  '{"type":"match","data":{"path":{"text":"a.ts"},"lines":{"text":"const foo = 1;\\n"},"line_number":1,"absolute_offset":0,"submatches":[{"match":{"text":"foo"},"start":6,"end":9}]}}';

describe("buildRipgrepArgs", () => {
  const base = { maxFileBytes: 1024 * 1024 };

  it("asks for JSON, reaches dotfiles, and stays out of .git", () => {
    const args = buildRipgrepArgs("foo", base);
    expect(args).toContain("--json");
    expect(args).toContain("--hidden");
    expect(args.slice(args.indexOf("--glob"), args.indexOf("--glob") + 2)).toEqual(["--glob", "!.git"]);
  });

  it("turns the case switch into an explicit flag instead of smart-case", () => {
    // rg's default is smart-case: leaving it alone would make a lowercase query
    // insensitive *and* an uppercase one sensitive, which is not what the Aa
    // toggle means.
    expect(buildRipgrepArgs("foo", base)).toContain("--ignore-case");
    expect(buildRipgrepArgs("foo", { ...base, matchCase: true })).toContain("--case-sensitive");
  });

  it("searches literally unless the regex switch is on", () => {
    expect(buildRipgrepArgs("a.b", base)).toContain("--fixed-strings");
    expect(buildRipgrepArgs("a.b", { ...base, regex: true })).not.toContain("--fixed-strings");
  });

  it("adds the word switch", () => {
    expect(buildRipgrepArgs("foo", { ...base, wholeWord: true })).toContain("--word-regexp");
    expect(buildRipgrepArgs("foo", base)).not.toContain("--word-regexp");
  });

  it("turns the glob boxes into --glob / negated --glob", () => {
    const args = buildRipgrepArgs("foo", {
      ...base,
      include: "src/**/*.ts, *.md",
      exclude: "**/dist/**, **/*.min.js",
    });
    const globs: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === "--glob") globs.push(args[index + 1] ?? "");
    }
    expect(globs).toEqual(["!.git", "src/**/*.ts", "*.md", "!**/dist/**", "!**/*.min.js"]);
  });

  it("passes the pattern through --regexp so a leading dash is never a flag", () => {
    const args = buildRipgrepArgs("-foo", base);
    const at = args.indexOf("--regexp");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]).toBe("-foo");
    expect(args.slice(0, at)).not.toContain("-foo");
  });

  it("puts scoped files after -- and names the working directory otherwise", () => {
    const scoped = buildRipgrepArgs("foo", { ...base, files: ["src/app.ts", "README.md"] });
    expect(scoped.slice(scoped.indexOf("--") + 1)).toEqual(["src/app.ts", "README.md"]);

    // `.` is not cosmetic: `rg PATTERN` with no path and a non-TTY stdin reads
    // stdin instead of walking the directory, so omitting it hangs the search
    // with no output at all. Verified by running it.
    const unscoped = buildRipgrepArgs("foo", { ...base, files: [] });
    expect(unscoped.slice(unscoped.indexOf("--") + 1)).toEqual(["."]);
  });

  it("carries the per-file size ceiling", () => {
    const args = buildRipgrepArgs("foo", { maxFileBytes: 512 });
    expect(args[args.indexOf("--max-filesize") + 1]).toBe("512");
  });
});

describe("unpackedBinaryPath", () => {
  /**
   * A repair, not a preference: measured on a real packaged build, `existsSync`
   * answers true for a path inside app.asar (the asar layer hides the archive)
   * while `spawn` on that same path fails with ENOENT — on Electron 44.9.3 and
   * on 40.2.1 alike. Only the `app.asar.unpacked` twin runs. These cases pin
   * the transform that makes that rewrite, and that it leaves dev paths and
   * already-unpacked paths untouched.
   */
  it("moves a Windows path out of the archive", () => {
    expect(
      unpackedBinaryPath("C:\\Program Files\\Multica\\resources\\app.asar\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe"),
    ).toBe(
      "C:\\Program Files\\Multica\\resources\\app.asar.unpacked\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe",
    );
  });

  it("moves a POSIX path out of the archive", () => {
    expect(unpackedBinaryPath("/Applications/Multica.app/Contents/Resources/app.asar/node_modules/@vscode/ripgrep/bin/rg"))
      .toBe("/Applications/Multica.app/Contents/Resources/app.asar.unpacked/node_modules/@vscode/ripgrep/bin/rg");
  });

  it("leaves an unpackaged path alone", () => {
    const dev = "D:/GoProjects/multica/node_modules/@vscode/ripgrep/bin/rg.exe";
    expect(unpackedBinaryPath(dev)).toBe(dev);
  });

  it("does not append twice to a path that is already unpacked", () => {
    const already = "/opt/Multica/resources/app.asar.unpacked/node_modules/@vscode/ripgrep/bin/rg";
    expect(unpackedBinaryPath(already)).toBe(already);
  });

  it("only rewrites a whole `app.asar` segment, not a name that starts with it", () => {
    // A sibling such as `app.asar-cache` or `app.asar.bak` is a different
    // directory. Rewriting it would point the search at a path that does not
    // exist, which reads as "ripgrep installed but never used".
    const path =
      "C:\\Users\\dev\\app.asar-cache\\resources\\app.asar\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe";
    expect(unpackedBinaryPath(path)).toBe(
      "C:\\Users\\dev\\app.asar-cache\\resources\\app.asar.unpacked\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe",
    );
  });
});

describe("RipgrepJsonParser", () => {
  it("parses a captured match event into a renderable hit", () => {
    const stream = parser();
    const hits = run(stream, `${CAPTURED_MATCH}\n${endEvent("a.ts")}`);

    expect(hits).toEqual([
      {
        path: "a.ts",
        totalMatches: 1,
        // `text` is the matched span itself. It is what lets replace re-read the
        // file and check the hit is still on that text before overwriting it —
        // see `search-replace.ts`.
        matches: [{ line: 1, column: 7, length: 3, preview: "const foo = 1;", text: "foo" }],
      },
    ]);
  });

  it("hands a file back from push and nothing from finish once it is closed", () => {
    // The contract the caller depends on: a file is returned exactly once.
    const stream = parser();
    const fromPush = stream.push(`${matchEvent("a.ts", "foo\n", 1, [[0, 3]])}${endEvent("a.ts")}`);
    expect(fromPush.map((hit) => hit.path)).toEqual(["a.ts"]);
    expect(stream.finish()).toEqual([]);
  });

  it("returns a file as soon as its end event arrives", () => {
    const stream = parser();
    const first = stream.push(
      `${matchEvent("a.ts", "foo\n", 1, [[0, 3]])}${endEvent("a.ts")}`,
    );
    // Streamed, not held back until the process exits.
    expect(first.map((hit) => hit.path)).toEqual(["a.ts"]);
    expect(stream.progress.files).toBe(1);
  });

  it("normalises Windows paths", () => {
    const stream = parser();
    stream.push(matchEvent("src\\main\\app.ts", "foo\n", 2, [[0, 3]]));
    expect(stream.finish()[0]?.path).toBe("src/main/app.ts");
  });

  it("keeps several matches on one line apart", () => {
    const stream = parser();
    const [hit] = run(stream, `${matchEvent("a.ts", "foo foo\n", 9, [[0, 3], [4, 7]])}${endEvent("a.ts")}`);
    expect(hit?.totalMatches).toBe(2);
    expect(hit?.matches.map((entry) => entry.column)).toEqual([1, 5]);
  });

  it("converts byte offsets to UTF-16 columns for multi-byte text", () => {
    const stream = parser();
    // "日本語 foo": the three CJK characters are 9 bytes but 3 UTF-16 units, so
    // a byte offset used directly would put the highlight three columns late.
    const bytes = Buffer.byteLength("日本語 ", "utf8");
    stream.push(matchEvent("a.ts", "日本語 foo\n", 1, [[bytes, bytes + 3]]));
    const [hit] = stream.finish();
    expect(hit?.matches[0]?.column).toBe(5);
    expect(hit?.matches[0]?.length).toBe(3);
  });

  it("strips the line ending a Windows file leaves on the preview", () => {
    const stream = parser();
    stream.push(matchEvent("a.cs", "foo\r\n", 1, [[0, 3]]));
    expect(stream.finish()[0]?.matches[0]?.preview).toBe("foo");
  });

  it("reassembles an event split across chunks", () => {
    const stream = parser();
    const whole = `${matchEvent("a.ts", "foo\n", 1, [[0, 3]])}`;
    expect(stream.push(whole.slice(0, 20))).toEqual([]);
    stream.push(whole.slice(20));
    expect(stream.finish().map((hit) => hit.path)).toEqual(["a.ts"]);
  });

  it("reads the scanned count from the summary, since skipped files emit nothing", () => {
    const stream = parser();
    stream.push(event({ type: "summary", data: { stats: { searches: 42, matches: 3 } } }));
    expect(stream.progress.scanned).toBe(42);
  });

  it("ignores a line that is not JSON", () => {
    const stream = parser();
    stream.push("rg: some warning\n");
    expect(stream.finish()).toEqual([]);
  });

  it("caps matches per file but keeps counting them", () => {
    const stream = parser({ maxMatchesPerFile: 1 });
    const [hit] = run(stream, `${matchEvent("a.ts", "foo foo\n", 1, [[0, 3], [4, 7]])}${endEvent("a.ts")}`);
    expect(hit?.matches).toHaveLength(1);
    expect(hit?.totalMatches).toBe(2);
  });

  it("stops once the total match ceiling is reached", () => {
    const stream = parser({ maxMatches: 2 });
    stream.push(
      matchEvent("a.ts", "foo\n", 1, [[0, 3]]) + matchEvent("a.ts", "foo\n", 2, [[0, 3]]),
    );
    expect(stream.stopped).toBe(true);
  });

  it("stops once the file ceiling is reached", () => {
    const stream = parser({ maxFiles: 1 });
    const one = (path: string) => `${matchEvent(path, "foo\n", 1, [[0, 3]])}${endEvent(path)}`;
    const hits = run(stream, one("a.ts"), one("b.ts"));
    expect(stream.stopped).toBe(true);
    expect(hits.map((hit) => hit.path)).toEqual(["a.ts"]);
  });

  it("keeps the open file when the process was killed mid-file", () => {
    const stream = parser();
    // No `end`: rg was killed right after printing the match.
    stream.push(matchEvent("a.ts", "foo\n", 1, [[0, 3]]));
    expect(stream.finish().map((hit) => hit.path)).toEqual(["a.ts"]);
  });
});

/**
 * One run against the real binary, when there is one.
 *
 * The tests above pin the format; this pins the *contract*: the argument vector
 * rg actually accepts produces events the parser understands. It skips rather
 * than fails without ripgrep, because the fallback scanner is a supported
 * configuration and pretending otherwise would make the suite lie.
 */
describe("ripgrep, live", () => {
  it("finds a literal, ignores a case variant, and counts both files", async (context) => {
    const binary = await resolveRipgrepBinary();
    if (!binary) {
      context.skip();
      return;
    }

    const dir = await mkdtemp(join(tmpdir(), "multica-rg-"));
    await writeFile(join(dir, "hit.ts"), "const needle = 1;\nconst NEEDLE = 2;\n");
    await writeFile(join(dir, "miss.ts"), "nothing to see\n");

    const stream = parser();
    const args = buildRipgrepArgs("needle", { matchCase: true, maxFileBytes: 1024 * 1024 });
    const collected: ReturnType<RipgrepJsonParser["finish"]> = [];

    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn(binary, args, { cwd: dir, windowsHide: true });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        collected.push(...stream.push(chunk));
      });
      child.on("error", reject);
      child.on("close", () => resolvePromise());
    });
    collected.push(...stream.finish());

    const hits = collected;
    expect(hits.map((hit) => hit.path)).toEqual(["hit.ts"]);
    expect(hits[0]?.matches[0]?.line).toBe(1);
    // Both files were searched even though only one matched.
    expect(stream.progress.scanned).toBe(2);
  }, 20_000);
});

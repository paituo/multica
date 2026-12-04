import { describe, expect, it } from "vitest";
import type { ExplorerSearchMatch } from "../../../../shared/explorer-api";
import {
  escapeRegExp,
  hitMoved,
  lineTextAt,
  planFile,
  previewLines,
  replaceExpression,
  replaceInText,
  replacementFor,
  summarisePlans,
  type ReplaceOptions,
} from "./search-replace";

const literal: ReplaceOptions = {
  term: "foo",
  replacement: "bar",
  matchCase: false,
  wholeWord: false,
  regex: false,
};

/** A hit as the search would report it for `foo` at 1-based column 5. */
function hit(line: number, column: number, text: string): ExplorerSearchMatch {
  return { line, column, length: text.length, preview: "", text };
}

describe("replaceExpression", () => {
  it("treats the term literally unless the regex switch is on", () => {
    // The search runs ripgrep with `--fixed-strings`, so a dot must not become
    // "any character" here.
    expect(replaceExpression({ ...literal, term: "a.b" })?.source).toBe("a\\.b");
    expect(replaceExpression({ ...literal, term: "a.b", regex: true })?.source).toBe("a.b");
  });

  it("is case-insensitive only while the Aa switch is off", () => {
    expect(replaceExpression(literal)?.flags).toContain("i");
    expect(replaceExpression({ ...literal, matchCase: true })?.flags).not.toContain("i");
  });

  it("is always global", () => {
    expect(replaceExpression(literal)?.flags).toContain("g");
  });

  it("wraps the term in word boundaries for whole-word mode", () => {
    expect(replaceExpression({ ...literal, wholeWord: true })?.source).toBe("\\b(?:foo)\\b");
  });

  it("answers null for an empty term or an unusable pattern", () => {
    expect(replaceExpression({ ...literal, term: "" })).toBeNull();
    expect(replaceExpression({ ...literal, term: "a(", regex: true })).toBeNull();
  });
});

describe("escapeRegExp", () => {
  it("escapes every character with a meaning", () => {
    expect(escapeRegExp("a.b*c+d?e^f$g(h)i[j]k{l}m|n\\o")).toBe(
      "a\\.b\\*c\\+d\\?e\\^f\\$g\\(h\\)i\\[j\\]k\\{l\\}m\\|n\\\\o",
    );
  });
});

describe("replacementFor", () => {
  it("keeps `$&` meaning 'the match' only for a regex search", () => {
    expect(replacementFor("[$&]", true)).toBe("[$&]");
    // Literal mode doubles the dollar, so `String.replace` reads it as one `$`
    // followed by a literal `&` instead of substituting the match.
    expect(replacementFor("[$&]", false)).toBe("[$$&]");
    expect("x".replace(/x/g, replacementFor("[$&]", false))).toBe("[$&]");
    expect(replacementFor("$1", false)).toBe("$$1");
  });

  it("preserves a literal dollar the reader typed", () => {
    expect("cost 5".replace(replaceExpression({ ...literal, term: "5" })!, replacementFor("$6", false))).toBe(
      "cost $6",
    );
  });
});

describe("lineTextAt", () => {
  it("drops the carriage return of a CRLF line", () => {
    expect(lineTextAt(["a\r", "b\r"], 1)).toBe("a");
  });

  it("answers null outside the file", () => {
    expect(lineTextAt(["a"], 0)).toBeNull();
    expect(lineTextAt(["a"], 2)).toBeNull();
  });
});

describe("hitMoved", () => {
  it("accepts a hit that still sits on the same text", () => {
    const text = "let foo = 1;\nlet bar = 2;\n";
    expect(hitMoved(text, [hit(1, 5, "foo")])).toBe(false);
  });

  it("refuses a hit whose column now holds different text", () => {
    const text = "let qux = 1;\n";
    expect(hitMoved(text, [hit(1, 5, "foo")])).toBe(true);
  });

  it("refuses a hit on a line that no longer exists", () => {
    expect(hitMoved("one line\n", [hit(9, 1, "foo")])).toBe(true);
  });

  it("has nothing to check when the engine did not report the span", () => {
    // Backends that do not fill `text` still get a replace; the count check in
    // `replaceInText` is what protects them.
    expect(hitMoved("anything", [{ line: 1, column: 1, length: 3, preview: "" }])).toBe(false);
  });
});

describe("replaceInText", () => {
  it("replaces every occurrence, not only the recorded ones", () => {
    // The hit list is capped per file; a replace must cover the whole file.
    const text = "foo foo foo\n";
    const outcome = replaceInText(text, [hit(1, 1, "foo")], literal);
    expect(outcome).toEqual({ status: "apply", text: "bar bar bar\n", count: 3 });
  });

  it("keeps the file's line endings", () => {
    const text = "foo\r\nfoo\r\n";
    const outcome = replaceInText(text, [hit(1, 1, "foo")], literal);
    expect(outcome).toMatchObject({ status: "apply", text: "bar\r\nbar\r\n" });
  });

  it("refuses a file whose hit moved", () => {
    expect(replaceInText("nothing here\n", [hit(1, 1, "foo")], literal)).toEqual({ status: "stale" });
  });

  it("reports unchanged when the replacement is identical", () => {
    const outcome = replaceInText("foo\n", [hit(1, 1, "foo")], { ...literal, replacement: "foo" });
    expect(outcome).toEqual({ status: "unchanged" });
  });

  it("reports unchanged when no hit is left at all", () => {
    expect(replaceInText("bar\n", [{ line: 1, column: 1, length: 3, preview: "" }], literal)).toEqual({
      status: "unchanged",
    });
  });

  it("substitutes capture groups for a regex search", () => {
    const options: ReplaceOptions = {
      term: "(\\w+)@example\\.com",
      replacement: "$1@test.org",
      matchCase: true,
      wholeWord: false,
      regex: true,
    };
    const outcome = replaceInText("me@example.com\n", [], options);
    expect(outcome).toEqual({ status: "apply", text: "me@test.org\n", count: 1 });
  });

  it("respects whole-word mode", () => {
    const options: ReplaceOptions = { ...literal, wholeWord: true };
    const outcome = replaceInText("foo foobar foo\n", [hit(1, 1, "foo")], options);
    expect(outcome).toMatchObject({ status: "apply", count: 2, text: "bar foobar bar\n" });
  });
});

describe("previewLines", () => {
  it("shows the line before and after, once per line", () => {
    const text = "a foo\nb foo foo\n";
    const lines = previewLines(text.split("\n"), [hit(1, 3, "foo"), hit(2, 3, "foo"), hit(2, 7, "foo")], literal);
    expect(lines).toEqual([
      { line: 1, before: "a foo", after: "a bar" },
      { line: 2, before: "b foo foo", after: "b bar bar" },
    ]);
  });

  it("caps how many lines one file shows", () => {
    const text = "foo\nfoo\nfoo\nfoo\n";
    const matches = [hit(1, 1, "foo"), hit(2, 1, "foo"), hit(3, 1, "foo"), hit(4, 1, "foo")];
    expect(previewLines(text.split("\n"), matches, literal, 2)).toHaveLength(2);
  });
});

describe("planFile and summarisePlans", () => {
  it("keeps the new text beside the plan so the caller writes exactly what was shown", () => {
    const { plan, next } = planFile("repo", "a.ts", "foo\n", [hit(1, 1, "foo")], literal);
    expect(plan).toMatchObject({ path: "a.ts", status: "apply", count: 1 });
    expect(next).toBe("bar\n");
  });

  it("carries no text for a skipped file", () => {
    const { plan, next } = planFile("repo", "a.ts", "gone\n", [hit(1, 1, "foo")], literal);
    expect(plan.status).toBe("stale");
    expect(next).toBeNull();
  });

  it("totals the files that will change and the ones that will not", () => {
    const plans = [
      planFile("r", "a.ts", "foo\n", [hit(1, 1, "foo")], literal).plan,
      planFile("r", "b.ts", "foo foo\n", [hit(1, 1, "foo")], literal).plan,
      planFile("r", "c.ts", "gone\n", [hit(1, 1, "foo")], literal).plan,
      planFile("r", "d.ts", "bar\n", [{ line: 1, column: 1, length: 3, preview: "" }], literal).plan,
    ];
    expect(summarisePlans(plans)).toMatchObject({
      totalMatches: 3,
      totalFiles: 2,
      staleFiles: 1,
      previewTruncated: false,
    });
  });
});

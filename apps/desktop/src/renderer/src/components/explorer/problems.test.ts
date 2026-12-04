import { describe, expect, it } from "vitest";
import { countProblems, displayPath, groupProblems, markerPath, severityOf, type MarkerLike } from "./problems";

function marker(overrides: Partial<MarkerLike> & Pick<MarkerLike, "startLineNumber">): MarkerLike {
  return {
    resource: { toString: () => "file:///w/main.go", fsPath: "/w/main.go" },
    severity: 8,
    message: "boom",
    source: "gopls",
    startColumn: 1,
    ...overrides,
  };
}

describe("severityOf", () => {
  it("maps Monaco's marker flags", () => {
    expect(severityOf(8)).toBe("error");
    expect(severityOf(4)).toBe("warning");
    expect(severityOf(2)).toBe("info");
    expect(severityOf(1)).toBe("hint");
  });

  it("treats a missing severity as info rather than error", () => {
    // 0 is what an unset marker carries; calling it an error would put a
    // non-problem at the top of the list.
    expect(severityOf(0)).toBe("info");
  });
});

describe("markerPath", () => {
  it("prefers the filesystem path over the URI string", () => {
    expect(markerPath(marker({ startLineNumber: 1 }))).toBe("/w/main.go");
    expect(
      markerPath({ ...marker({ startLineNumber: 1 }), resource: { toString: () => "inmemory://x" } }),
    ).toBe("inmemory://x");
  });
});

describe("groupProblems", () => {
  const markers = [
    marker({ startLineNumber: 40, severity: 1, message: "hint" }),
    marker({ startLineNumber: 10, severity: 8, message: "first error" }),
    marker({
      startLineNumber: 5,
      severity: 4,
      message: "warn elsewhere",
      resource: { toString: () => "file:///w/pkg/x.go", fsPath: "/w/pkg/x.go" },
    }),
  ];

  it("groups by file and orders files by path", () => {
    const files = groupProblems(markers);
    expect(files.map((file) => file.path)).toEqual(["/w/main.go", "/w/pkg/x.go"]);
    expect(files[0]?.problems).toHaveLength(2);
  });

  it("puts errors above hints inside a file", () => {
    const [main] = groupProblems(markers);
    expect(main?.problems.map((problem) => problem.message)).toEqual(["first error", "hint"]);
    expect(main?.counts).toEqual({ error: 1, warning: 0, info: 0, hint: 1 });
  });

  it("flattens an object-form code and keeps the source", () => {
    const [file] = groupProblems([
      marker({ startLineNumber: 1, code: { value: "SA4006" } as unknown as string }),
      marker({ startLineNumber: 2, source: undefined }),
    ]);
    expect(file?.problems[0]?.code).toBe("SA4006");
    expect(file?.problems[1]?.source).toBeNull();
  });

  it("returns nothing for no markers", () => {
    expect(groupProblems([])).toEqual([]);
    expect(countProblems([])).toEqual({ error: 0, warning: 0, info: 0, hint: 0, total: 0 });
  });
});

describe("countProblems", () => {
  it("sums across files", () => {
    const counts = countProblems(groupProblems([
      marker({ startLineNumber: 1, severity: 8 }),
      marker({ startLineNumber: 2, severity: 4 }),
      marker({ startLineNumber: 3, severity: 4, resource: { toString: () => "a.go", fsPath: "/w/a.go" } }),
    ]));
    expect(counts).toEqual({ error: 1, warning: 2, info: 0, hint: 0, total: 3 });
  });
});

describe("displayPath", () => {
  it("strips the workspace root and normalises separators", () => {
    expect(displayPath("C:\\w\\pkg\\x.go", "C:\\w")).toBe("pkg/x.go");
    expect(displayPath("/w/main.go", "/w/")).toBe("main.go");
  });

  it("leaves an outside path alone, in slash form", () => {
    expect(displayPath("C:\\go\\src\\fmt\\print.go", "C:\\w")).toBe("C:/go/src/fmt/print.go");
    expect(displayPath("/w/main.go", null)).toBe("/w/main.go");
  });
});

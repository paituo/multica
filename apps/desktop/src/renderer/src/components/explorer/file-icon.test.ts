import { describe, expect, it } from "vitest";
import { fileExtension, fileIconKind } from "./file-icon";

describe("fileExtension", () => {
  it("answers the last dot segment, lowercased", () => {
    expect(fileExtension("a.TS")).toBe("ts");
    expect(fileExtension("archive.tar.gz")).toBe("gz");
  });

  it("looks at the base name only", () => {
    // `src.d/app` has no extension; treating the directory's dot as one would
    // make the icon depend on the folder name.
    expect(fileExtension("src.d/app")).toBe("");
    expect(fileExtension("src.d/app.go")).toBe("go");
  });

  it("does not treat a leading dot as an extension", () => {
    // `.gitignore` is a name, not a `gitignore` file.
    expect(fileExtension(".gitignore")).toBe("");
    expect(fileExtension("dir/.env")).toBe("");
  });

  it("answers empty for no extension, a trailing dot, or an empty name", () => {
    expect(fileExtension("Makefile")).toBe("");
    expect(fileExtension("odd.")).toBe("");
    expect(fileExtension("")).toBe("");
  });
});

describe("fileIconKind", () => {
  it.each([
    ["src/app.ts", "code"],
    ["main.go", "code"],
    ["App.tsx", "code"],
    ["index.html", "markup"],
    ["logo.svg", "markup"],
    ["styles.scss", "stylesheet"],
    ["tsconfig.json", "config"],
    ["README.md", "doc"],
    ["report.csv", "sheet"],
    ["shot.png", "image"],
    ["song.flac", "audio"],
    ["clip.mp4", "video"],
    ["bundle.tar", "archive"],
    ["run.sh", "shell"],
    ["schema.sql", "database"],
  ])("maps %s to %s by extension", (path, kind) => {
    expect(fileIconKind(path)).toBe(kind);
  });

  it("recognises the landmark files an extension cannot express", () => {
    // Both end in a config extension, but a reader scanning a tree is looking
    // for exactly these two, and a generic gear hides them.
    expect(fileIconKind("package.json")).toBe("package");
    expect(fileIconKind("packages/ui/package.json")).toBe("package");
    expect(fileIconKind("go.mod")).toBe("package");
    expect(fileIconKind("Makefile")).toBe("package");
    expect(fileIconKind("Dockerfile")).toBe("package");
    // A suffix does not defeat the name: `Dockerfile.dev` is still that file.
    expect(fileIconKind("Dockerfile.dev")).toBe("package");
  });

  it("gives every lock file the same glyph", () => {
    expect(fileIconKind("pnpm-lock.yaml")).toBe("lock");
    expect(fileIconKind("yarn.lock")).toBe("lock");
    expect(fileIconKind("go.sum")).toBe("lock");
    // Not in the name table, but the suffix is unambiguous.
    expect(fileIconKind("vendor/thing.lock")).toBe("lock");
    expect(fileIconKind("lock")).toBe("lock");
  });

  it("does not read a dotfile as an extension", () => {
    expect(fileIconKind(".gitignore")).toBe("config");
    expect(fileIconKind(".env")).toBe("config");
  });

  it("is case-insensitive about names and extensions", () => {
    expect(fileIconKind("LICENSE")).toBe("doc");
    expect(fileIconKind("Package.JSON")).toBe("package");
    expect(fileIconKind("SHOT.PNG")).toBe("image");
  });

  it("falls back to the default for an unknown or absent extension", () => {
    expect(fileIconKind("mystery.zzz")).toBe("default");
    expect(fileIconKind("Makefile.local")).toBe("default");
    expect(fileIconKind("no-extension")).toBe("default");
  });

  it("only looks at the last segment of a path", () => {
    expect(fileIconKind("src/go/main.ts")).toBe("code");
    // A directory named after a type must not colour a file of another type.
    expect(fileIconKind("icon.png/notes.txt")).toBe("doc");
  });
});

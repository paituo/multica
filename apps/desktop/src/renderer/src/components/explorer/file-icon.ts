/**
 * File-type icons for the tree.
 *
 * VS Code's Seti theme gives every extension its own glyph and colour; this is
 * the same idea on top of the icon set the product already ships, since a new
 * icon means a new drawing in `packages/ui/icons/drawings` and that is not a
 * decision a tree row should force.
 *
 * Two things this deliberately does *not* do:
 *
 * - it does not colour the row's git decoration. Seti colours the *icon* by
 *   type and VS Code colours the *name* by status; keeping them separate is
 *   what makes "a modified TypeScript file" readable at a glance — the icon
 *   says what it is, the name says what happened to it. The tree applies the
 *   status colour to the name and the badge, and leaves the icon alone.
 * - it does not consult the file's contents. A `.ts` file that is actually JSON
 *   is still a `.ts` file here, because the tree lists 20 000 paths and reading
 *   them to pick an icon is not a trade anyone would accept.
 */

/** Coarse buckets — one icon each, chosen to be discriminable at 14 px. */
export type FileIconKind =
  | "code"
  | "markup"
  | "stylesheet"
  | "config"
  | "doc"
  | "sheet"
  | "image"
  | "audio"
  | "video"
  | "archive"
  | "shell"
  | "lock"
  | "package"
  | "database"
  | "default";

const CODE = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "go",
  "py",
  "rb",
  "rs",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "swift",
  "scala",
  "vue",
  "svelte",
  "dart",
  "lua",
  "pl",
  "ex",
  "exs",
  "erl",
  "clj",
  "zig",
  "nim",
];

const MARKUP = ["html", "htm", "xml", "svg", "xhtml"];
const STYLESHEET = ["css", "scss", "sass", "less", "styl"];
const CONFIG = ["json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "cfg", "properties", "env"];
const DOC = ["md", "mdx", "txt", "rst", "adoc", "org", "tex"];
const SHEET = ["csv", "tsv", "xls", "xlsx", "ods"];
const IMAGE = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "heic", "tiff"];
const AUDIO = ["mp3", "wav", "flac", "ogg", "m4a", "aac", "opus"];
const VIDEO = ["mp4", "mov", "webm", "mkv", "avi", "m4v"];
const ARCHIVE = ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar"];
const SHELL = ["sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "psm1"];
const DATABASE = ["sql", "sqlite", "db", "prisma"];

function bucketOf(extension: string): FileIconKind | null {
  if (CODE.includes(extension)) return "code";
  if (MARKUP.includes(extension)) return "markup";
  if (STYLESHEET.includes(extension)) return "stylesheet";
  if (CONFIG.includes(extension)) return "config";
  if (DOC.includes(extension)) return "doc";
  if (SHEET.includes(extension)) return "sheet";
  if (IMAGE.includes(extension)) return "image";
  if (AUDIO.includes(extension)) return "audio";
  if (VIDEO.includes(extension)) return "video";
  if (ARCHIVE.includes(extension)) return "archive";
  if (SHELL.includes(extension)) return "shell";
  if (DATABASE.includes(extension)) return "database";
  return null;
}

/**
 * Whole-name cases that an extension cannot express.
 *
 * `package.json` and `pnpm-lock.yaml` both end in a config extension, but a
 * reader scanning a tree is looking for exactly those two landmarks, and the
 * generic gear makes them invisible.
 */
const BY_NAME: Readonly<Record<string, FileIconKind>> = {
  "package.json": "package",
  "package-lock.json": "lock",
  "pnpm-lock.yaml": "lock",
  "yarn.lock": "lock",
  "bun.lockb": "lock",
  "go.sum": "lock",
  "cargo.lock": "lock",
  "composer.lock": "lock",
  "go.mod": "package",
  "go.work": "package",
  "cargo.toml": "package",
  "pyproject.toml": "package",
  "requirements.txt": "package",
  "pom.xml": "package",
  "build.gradle": "package",
  "build.gradle.kts": "package",
  makefile: "package",
  dockerfile: "package",
  ".dockerignore": "package",
  license: "doc",
  "license.md": "doc",
  ".gitignore": "config",
  ".gitattributes": "config",
  ".gitmodules": "config",
  ".editorconfig": "config",
  ".env": "config",
};

/**
 * The last dot-segment of a name, lowercased — or `""` when there is none.
 *
 * A dotfile (`.gitignore`) has no extension in this sense: `path.split(".")`
 * would answer `gitignore`, which is not an extension and would never match a
 * bucket. Leading dots are stripped from the *name* before looking, so the
 * whole-name table stays the only place a dotfile is described.
 */
export function fileExtension(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function fileIconKind(path: string): FileIconKind {
  const base = (path.split("/").pop() ?? path).toLowerCase();
  const named = BY_NAME[base];
  if (named) return named;
  // `Dockerfile.dev` and friends: the prefix identifies them even with a suffix.
  if (base.startsWith("dockerfile")) return "package";
  if (base === "lock" || base.endsWith(".lock")) return "lock";
  return bucketOf(fileExtension(base)) ?? "default";
}

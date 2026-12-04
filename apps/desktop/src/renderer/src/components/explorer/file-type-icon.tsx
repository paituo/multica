import {
  BookOpenText,
  Code,
  CodeXml,
  Database,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Lock,
  Package,
  Palette,
  Settings2,
  SquareTerminal,
} from "@multica/ui/icons";
import { fileIconKind, type FileIconKind } from "./file-icon";

/**
 * The glyph and tint for each bucket in `file-icon.ts`.
 *
 * Colours are picked to stay legible on both themes — mid-saturation hues
 * rather than the near-black/near-white palette, because these sit next to
 * `text-foreground` at 14 px and a low-contrast icon reads as a smudge.
 */
const SPEC: Record<FileIconKind, { Icon: typeof File; tint: string }> = {
  code: { Icon: FileCode, tint: "text-sky-500" },
  markup: { Icon: CodeXml, tint: "text-orange-500" },
  stylesheet: { Icon: Palette, tint: "text-pink-500" },
  config: { Icon: Settings2, tint: "text-slate-400" },
  doc: { Icon: FileText, tint: "text-slate-400" },
  sheet: { Icon: FileSpreadsheet, tint: "text-emerald-500" },
  image: { Icon: FileImage, tint: "text-violet-500" },
  audio: { Icon: FileAudio, tint: "text-teal-500" },
  video: { Icon: FileVideo, tint: "text-fuchsia-500" },
  archive: { Icon: FileArchive, tint: "text-amber-600" },
  shell: { Icon: SquareTerminal, tint: "text-lime-600" },
  lock: { Icon: Lock, tint: "text-amber-500" },
  package: { Icon: Package, tint: "text-red-400" },
  database: { Icon: Database, tint: "text-cyan-500" },
  default: { Icon: File, tint: "text-muted-foreground" },
};

/** Markdown gets its own glyph: it is the one doc kind with a rendered mode. */
const MARKDOWN = { Icon: BookOpenText, tint: "text-blue-400" };

/**
 * The icon for one file row.
 *
 * `aria-hidden` throughout: the row already carries the file name, and a screen
 * reader announcing "spreadsheet icon report.csv" adds noise rather than
 * information.
 */
export function FileTypeIcon({ path, className = "" }: { path: string; className?: string }) {
  const kind = fileIconKind(path);
  const { Icon, tint } =
    kind === "doc" && /\.mdx?$/i.test(path) ? MARKDOWN : (SPEC[kind] ?? { Icon: Code, tint: "" });
  return <Icon className={["size-3.5 shrink-0", tint, className].filter(Boolean).join(" ")} aria-hidden="true" />;
}

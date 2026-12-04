import { useEffect, useRef, useState } from "react";
import { ArrowRight, X } from "@multica/ui/icons";
import { parseGotoLine } from "./goto-line";
import type { ExplorerStrings } from "./strings";

/**
 * VS Code's "go to line" widget, which this build did not have.
 *
 * The editor kernel here is the standalone API, not the full workbench: the
 * `Ctrl+G` chord belongs to VS Code's quick-access service, and only the
 * services this window loads (`base`, `host`) are present, so the key reaches
 * neither a command nor a widget. Without one, a long file could only be
 * navigated by the scrollbar — the reason this floats over the pane rather than
 * living in the toolbar.
 */
export function GotoLineBar({
  strings,
  lineCount,
  onGo,
  onClose,
}: {
  strings: ExplorerStrings;
  /** Used to clamp and to tell the reader which numbers exist. */
  lineCount: number;
  onGo: (target: { line: number; column: number }) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus on open so the chord can be followed by digits with nothing in
  // between; select so a second `Ctrl+G` replaces the previous attempt.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const parsed = parseGotoLine(value, lineCount);
  const invalid = value.trim().length > 0 && parsed === null;

  const submit = () => {
    if (parsed) onGo(parsed);
  };

  return (
    <div
      className="absolute right-3 top-2 z-30 flex items-center gap-1 rounded-md border border-border bg-popover/95 px-1.5 py-1 shadow-md backdrop-blur"
      role="dialog"
      aria-label={strings.goToLine}
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
        placeholder={strings.gotoLinePlaceholder}
        aria-label={strings.goToLine}
        aria-invalid={invalid}
        spellCheck={false}
        className={[
          "w-28 bg-transparent text-[12px] outline-none",
          invalid ? "text-destructive" : "text-foreground",
          "placeholder:text-muted-foreground",
        ].join(" ")}
      />
      {/* The denominator is what makes typing a number safe: it says how far the
          document goes without the reader having to scroll to the end. */}
      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
        {invalid ? strings.gotoLineInvalid : `/${lineCount}`}
      </span>
      <button
        type="button"
        onClick={submit}
        disabled={parsed === null}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent disabled:opacity-40"
        aria-label={strings.goToLine}
        title={strings.goToLine}
      >
        <ArrowRight className="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onClose}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent"
        aria-label={strings.close}
        title={strings.close}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

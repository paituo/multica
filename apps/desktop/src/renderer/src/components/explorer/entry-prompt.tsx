import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * The one-line text prompt behind every write command that needs a name.
 *
 * VS Code uses an inline input inside the tree row. This window uses a small
 * centred dialog instead, for two reasons that are about this codebase rather
 * than taste: the tree virtualises nothing but *is* a single tab stop with its
 * own arrow-key model (an inline input fights it), and creating a file inside a
 * collapsed folder would put the input somewhere the reader cannot see.
 *
 * The dialog owns no I/O: it collects a string and hands it back. Everything
 * that can fail — "that name is taken", "no such folder" — arrives as `error`
 * from the caller, so a failed attempt keeps the dialog open with the text the
 * reader typed still in it.
 */
export type PromptRequest = {
  title: string;
  label: string;
  /** Pre-filled and selected, so typing replaces it the way `F2` does. */
  initialValue: string;
  confirm: string;
  cancel: string;
  /** A second line naming the destination directory. */
  hint?: string;
};

export function EntryPrompt({
  request,
  error,
  onSubmit,
  onCancel,
}: {
  request: PromptRequest;
  /** Message from the previous attempt; the dialog stays open while it is set. */
  error?: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(request.initialValue);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    // `F2` selects the stem, not the whole name, so renaming `a.ts` to `b.ts`
    // does not make the reader retype the extension. `setSelectionRange` with
    // the dot index is the closest this gets without a file-specific control.
    const dot = request.initialValue.lastIndexOf(".");
    const end = dot > 0 ? dot : request.initialValue.length;
    input.setSelectionRange(0, end);
  }, [request.initialValue]);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    onSubmit(trimmed);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div
      // `fixed`, not `absolute`: this dialog is opened both from the window and
      // from inside a tab pane, and a pane is a scroll container — absolute
      // would centre it inside the scrolled content instead of the viewport.
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[18vh]"
      data-entry-prompt=""
      role="presentation"
      // A click on the backdrop cancels, the way Esc does. Clicks inside the
      // panel stop here so they never reach the tree underneath.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        className="flex w-[420px] max-w-[calc(100vw-48px)] flex-col gap-2 rounded-md border border-border bg-surface-raised p-3 text-[12px] shadow-[var(--menu-shadow)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <p className="font-medium text-foreground">{request.title}</p>
        {request.hint && <p className="-mt-1 truncate text-[11px] text-muted-foreground">{request.hint}</p>}
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">{request.label}</span>
          <input
            ref={inputRef}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label={request.label}
            data-entry-prompt-input=""
            className="h-7 rounded-sm border border-border bg-background px-2 text-[12px] text-foreground outline-none focus-visible:border-primary"
          />
        </label>
        {error && (
          <p className="text-[11px] text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="mt-1 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-7 rounded-sm px-2 text-[12px] text-muted-foreground hover:bg-accent/60"
          >
            {request.cancel}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={value.trim().length === 0}
            className="h-7 rounded-sm bg-primary px-3 text-[12px] font-medium text-primary-foreground disabled:opacity-40"
          >
            {request.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

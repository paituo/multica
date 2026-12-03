import { useCallback, useEffect, useRef, useState } from "react";
import { parseDocumentSymbols, type OutlineNode } from "./document-symbols";
import type { LspConnection } from "./lsp-client";
import type { monaco } from "./monaco-setup";

/**
 * The document's symbol tree, kept in step with the model on screen.
 *
 * Two things make this more than one `sendRequest`:
 *
 * - **gopls answers before it is done.** The first `documentSymbol` for a file in
 *   a cold workspace comes back empty while the package loads; a second request a
 *   few hundred milliseconds later returns the tree. Treating the first empty
 *   answer as final is what made the outline look broken. So an empty answer is
 *   retried on a short backoff, and only then accepted.
 * - **The model is replaced, not edited.** This window is read-only, so a new
 *   symbol tree is needed exactly when the model changes identity (another file,
 *   or a refresh that rebuilt it) — never per keystroke.
 */

export type OutlineStatus = "idle" | "loading" | "ready" | "empty" | "failed";

export type OutlineState = {
  status: OutlineStatus;
  symbols: OutlineNode[];
  /** Server error text, shown as the tooltip on the outline's empty state. */
  message: string | null;
};

const EMPTY: OutlineState = { status: "idle", symbols: [], message: null };

/**
 * Retry schedule for an empty answer, in milliseconds. Cumulative waits, not
 * fixed intervals: a cold index of a large module takes seconds, a warm one
 * answers immediately, and nothing in between deserves a tight poll.
 */
const RETRY_DELAYS = [0, 400, 1_200, 3_000];

export function useDocumentSymbols(
  connection: LspConnection | null,
  model: monaco.editor.ITextModel | null,
  enabled: boolean,
): { state: OutlineState; reload: () => void } {
  const [state, setState] = useState<OutlineState>(EMPTY);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((current) => current + 1), []);
  /** Latest URI requested, so a stale answer cannot overwrite a newer file. */
  const requestedUri = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !connection || !model) {
      requestedUri.current = null;
      setState(EMPTY);
      return;
    }

    const uri = model.uri.toString();
    requestedUri.current = uri;
    let cancelled = false;
    let timer: number | null = null;

    const finish = (next: OutlineState) => {
      if (cancelled || requestedUri.current !== uri) return;
      setState(next);
    };

    setState({ status: "loading", symbols: [], message: null });

    const attempt = async (index: number): Promise<void> => {
      if (cancelled) return;
      try {
        const answer = await connection.client.sendRequest<unknown>("textDocument/documentSymbol", {
          textDocument: { uri },
        });
        if (cancelled) return;
        const symbols = parseDocumentSymbols(answer);
        if (symbols.length > 0) {
          finish({ status: "ready", symbols, message: null });
          return;
        }
        if (index + 1 < RETRY_DELAYS.length) {
          timer = window.setTimeout(() => void attempt(index + 1), RETRY_DELAYS[index + 1]);
          return;
        }
        // Empty after every retry: the file has no symbols (a `main.go` full of
        // blank lines), or the package failed to load. The outline says "no
        // symbols" either way; the server's diagnostics are a separate concern.
        finish({ status: "empty", symbols: [], message: null });
      } catch (error) {
        if (cancelled) return;
        // A request cancelled by a model swap is normal; anything else leaves
        // the outline empty with a reason the tooltip can show.
        finish({
          status: "failed",
          symbols: [],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };

    timer = window.setTimeout(() => void attempt(0), RETRY_DELAYS[0]);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [connection, model, enabled, version]);

  return { state, reload };
}

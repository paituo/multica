import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ipcMain, webContents, type IpcMainInvokeEvent } from "electron";
import {
  LSP_ATTACH_CHANNEL,
  LSP_DETACH_CHANNEL,
  LSP_RECEIVE_CHANNEL,
  LSP_SEND_CHANNEL,
  type LspAttachResult,
  type LspFailureReason,
} from "../shared/lsp-api";
import { resolveWindowRoot } from "./explorer-ipc";
import {
  attachSession,
  detachSession,
  detachWindow,
  sessionForHandle,
  setMessageSink,
} from "./lsp/registry";

/**
 * IPC surface for the explorer's language server.
 *
 * Three channels and no protocol knowledge: `attach` starts (or joins) a gopls
 * for the window's directory, `send` forwards one LSP message to it, and server
 * output comes back on `receive`. Everything above the wire is the renderer's
 * business, which is what lets a new language feature ship without touching
 * this file.
 *
 * Read-only, like the rest of the explorer: the server runs with
 * `GOFLAGS=-mod=readonly` and no client capability is advertised for
 * `workspace/applyEdit`, so nothing on this path can write to the checkout.
 */

const watchedWindows = new WeakSet<Electron.WebContents>();

export function setupLspIpc(): void {
  // Delivery is centralised here rather than in the registry so the registry
  // stays testable without an electron runtime.
  setMessageSink((webContentsId, sessionId, message) => {
    const target = webContents.fromId(webContentsId);
    if (!target || target.isDestroyed()) return;
    target.send(LSP_RECEIVE_CHANNEL, sessionId, message);
  });

  ipcMain.handle(
    LSP_ATTACH_CHANNEL,
    async (event: IpcMainInvokeEvent, target: unknown, repoId: unknown): Promise<LspAttachResult> => {
      watchWindow(event);

      const resolved = await resolveWindowRoot(
        event,
        target,
        typeof repoId === "string" && repoId.length > 0 ? repoId : null,
      );
      if (!("root" in resolved)) {
        return { ok: false, reason: mapFailure(resolved.reason), message: resolved.message };
      }
      if (!(await hasGoWorkspace(resolved.root))) {
        return { ok: false, reason: "no-module" };
      }

      const attached = await attachSession(event.sender.id, resolved.root);
      return attached;
    },
  );

  ipcMain.on(LSP_SEND_CHANNEL, (event, sessionId: unknown, message: unknown) => {
    if (typeof sessionId !== "string" || !message || typeof message !== "object") return;
    const session = sessionForHandle(event.sender.id, sessionId);
    // A stale handle (window reloaded, server recycled) drops the message
    // instead of throwing: the renderer's client will re-initialise.
    session?.send(message);
  });

  ipcMain.on(LSP_DETACH_CHANNEL, (event, sessionId: unknown) => {
    if (typeof sessionId !== "string") return;
    detachSession(event.sender.id, sessionId);
  });
}

function watchWindow(event: IpcMainInvokeEvent): void {
  const sender = event.sender;
  if (watchedWindows.has(sender)) return;
  watchedWindows.add(sender);
  sender.once("destroyed", () => detachWindow(sender.id));
}

function mapFailure(reason: string): LspFailureReason {
  if (reason === "outside-root" || reason === "not-a-directory") return reason;
  return "failed";
}

/**
 * A Go workspace is a directory that has — or sits under — a `go.mod` or
 * `go.work`. Checked before spawning because `gopls` with no module starts,
 * logs nothing useful, and answers every request with an empty result, which
 * from the UI is indistinguishable from "the server is slow".
 *
 * The walk stops at the first directory containing either file, mirroring the
 * way the Go toolchain resolves a module from the working directory.
 */
export async function hasGoWorkspace(root: string): Promise<boolean> {
  let current = root;
  for (let depth = 0; depth < 8; depth += 1) {
    if (await exists(join(current, "go.work")) || (await exists(join(current, "go.mod")))) {
      return true;
    }
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return false;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

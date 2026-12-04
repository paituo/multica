import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { wirePipes } from "./session";

/**
 * The pipe wiring, tested without a `gopls`.
 *
 * The regression this guards is not cosmetic: `stdin` is a writable stream, so
 * writing to a server that has already died emits an asynchronous `'error'`
 * event. With no listener, Node turns that into an uncaught exception and the
 * Electron main process exits — one crashed language server closed every open
 * window. A session must therefore report itself dead instead.
 */
describe("wirePipes", () => {
  const pipes = () => ({
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });

  it("turns a stdin error event into a dead session instead of an uncaught error", () => {
    const { stdin, stdout, stderr } = pipes();
    const onDead = vi.fn();
    wirePipes({ stdin, stdout, stderr }, { onMessage: vi.fn(), onLog: vi.fn(), onDead });

    // Exactly what a dead server produces: `write` fails asynchronously and the
    // stream emits `'error'`. Emitting it by hand keeps the test deterministic
    // (a real EPIPE needs a pipe whose reader has exited) — and it is the same
    // event, so "does anything listen" is the thing being asserted.
    expect(() => stdin.emit("error", new Error("write EPIPE"))).not.toThrow();
    expect(onDead).toHaveBeenCalledTimes(1);
    expect(String(onDead.mock.calls[0]?.[0])).toContain("stdin error");
    expect(String(onDead.mock.calls[0]?.[0])).toContain("EPIPE");
  });

  it("frames stdout into messages and drains stderr as log text", () => {
    const { stdin, stdout, stderr } = pipes();
    const onMessage = vi.fn();
    const onLog = vi.fn();
    wirePipes({ stdin, stdout, stderr }, { onMessage, onLog, onDead: vi.fn() });

    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: null });
    // Split across two chunks on purpose: the decoder must buffer.
    stdout.write(`Content-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`);
    stdout.write(body.slice(5));
    stderr.write("go: downloading something\n");

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, result: null });
    expect(onLog).toHaveBeenCalledTimes(1);
  });
});

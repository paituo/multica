import { describe, expect, it } from "vitest";
import { LspFrameDecoder, encodeLspMessage } from "./transport";

/**
 * The framing layer sits between `gopls`'s stdout and the renderer's message
 * reader. A bug here is not a wrong answer, it is a wedged session: one lost
 * byte and every later frame is parsed at the wrong offset.
 */

describe("encodeLspMessage", () => {
  it("writes a Content-Length header and a JSON body", () => {
    const encoded = encodeLspMessage({ jsonrpc: "2.0", method: "initialized" });
    const text = encoded.toString("utf8");
    const body = JSON.stringify({ jsonrpc: "2.0", method: "initialized" });

    expect(text).toBe(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });

  it("counts bytes, not characters", () => {
    // A Go file's diagnostics can carry Chinese text; a length computed from
    // `String.length` would undercount every multi-byte character and desync
    // the stream on the very first non-ASCII message.
    const encoded = encodeLspMessage({ message: "类型错误" });
    const [header, body] = encoded.toString("binary").split("\r\n\r\n");
    expect(Number(header?.split(": ")[1])).toBe(Buffer.byteLength(body ?? "", "binary"));
  });
});

describe("LspFrameDecoder", () => {
  it("decodes one frame", () => {
    const decoder = new LspFrameDecoder();
    expect(decoder.push(encodeLspMessage({ id: 1, result: null }))).toEqual([{ id: 1, result: null }]);
    expect(decoder.pendingBytes).toBe(0);
  });

  it("decodes frames split across arbitrary chunk boundaries", () => {
    const message = { jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { n: 1 } };
    const bytes = encodeLspMessage(message);
    const decoder = new LspFrameDecoder();
    const collected: unknown[] = [];

    // One byte at a time is the worst case a pipe can produce.
    for (const byte of bytes) {
      collected.push(...decoder.push(Buffer.from([byte])));
    }

    expect(collected).toEqual([message]);
    expect(decoder.pendingBytes).toBe(0);
  });

  it("decodes several frames delivered in one chunk", () => {
    const decoder = new LspFrameDecoder();
    const chunk = Buffer.concat([
      encodeLspMessage({ id: 1, result: "a" }),
      encodeLspMessage({ id: 2, result: "b" }),
    ]);

    expect(decoder.push(chunk)).toEqual([
      { id: 1, result: "a" },
      { id: 2, result: "b" },
    ]);
  });

  it("holds an incomplete body until the rest arrives", () => {
    const bytes = encodeLspMessage({ id: 7, result: "tail" });
    const decoder = new LspFrameDecoder();

    expect(decoder.push(bytes.subarray(0, bytes.length - 4))).toEqual([]);
    expect(decoder.pendingBytes).toBeGreaterThan(0);
    expect(decoder.push(bytes.subarray(bytes.length - 4))).toEqual([{ id: 7, result: "tail" }]);
  });

  it("skips a malformed body but keeps the next frame aligned", () => {
    const decoder = new LspFrameDecoder();
    const broken = Buffer.from("Content-Length: 3\r\n\r\n{{{", "ascii");
    const chunk = Buffer.concat([broken, encodeLspMessage({ id: 2, result: "ok" })]);

    expect(decoder.push(chunk)).toEqual([{ id: 2, result: "ok" }]);
  });

  it("ignores extra headers and matches the length header case-insensitively", () => {
    const body = JSON.stringify({ id: 3, result: true });
    const frame = `content-length: ${body.length}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n${body}`;
    const decoder = new LspFrameDecoder();

    expect(decoder.push(Buffer.from(frame, "utf8"))).toEqual([{ id: 3, result: true }]);
  });

  it("drops a header block that never terminates instead of growing without bound", () => {
    const decoder = new LspFrameDecoder();
    // 70 KB of a "header" that never ends: a protocol error, not a frame.
    decoder.push(Buffer.alloc(70 * 1024, 0x41));
    expect(decoder.pendingBytes).toBe(0);
  });
});

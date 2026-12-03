/**
 * LSP wire framing: `Content-Length: <n>\r\n[headers]\r\n\r\n<body>`.
 *
 * The same encoder/decoder pair runs on both sides of the pipe — the main
 * process speaks it to `gopls` on stdio, and the renderer's `MessageReader`
 * receives already-parsed objects, so only this side ever sees bytes.
 *
 * Kept dependency-free and byte-oriented on purpose: `vscode-jsonrpc` ships the
 * same thing, but pulling it in means its `exports` map decides whether the
 * bundler can resolve four different entry points, which is the class of
 * problem this file exists to avoid.
 */

const HEADER_END = Buffer.from("\r\n\r\n", "ascii");

export function encodeLspMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

/**
 * Incremental decoder. `push` takes arbitrary chunk boundaries — a pipe delivers
 * `Content-Length: 1234\r\n\r\n{...` in whatever pieces the OS felt like — and
 * returns whatever complete messages that chunk completed.
 */
export class LspFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  /** Set once a header block has been parsed and we are waiting for `remaining` bytes. */
  private remaining = 0;

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];

    for (;;) {
      if (this.remaining === 0) {
        const headerEnd = this.buffer.indexOf(HEADER_END);
        if (headerEnd === -1) {
          // A header longer than any sane header line means the stream is not
          // LSP; drop it rather than growing without bound.
          if (this.buffer.length > 64 * 1024) this.buffer = Buffer.alloc(0);
          return messages;
        }
        const header = this.buffer.subarray(0, headerEnd).toString("ascii");
        const length = parseContentLength(header);
        if (length === null) {
          // Unparseable header: skip this block and resynchronise on the next.
          this.buffer = this.buffer.subarray(headerEnd + HEADER_END.length);
          continue;
        }
        this.buffer = this.buffer.subarray(headerEnd + HEADER_END.length);
        this.remaining = length;
      }

      if (this.buffer.length < this.remaining) return messages;

      const body = this.buffer.subarray(0, this.remaining).toString("utf8");
      this.buffer = this.buffer.subarray(this.remaining);
      this.remaining = 0;
      try {
        messages.push(JSON.parse(body));
      } catch {
        // A malformed body is the server's problem; the next frame is still
        // framed correctly, so keep reading rather than tearing the session down.
      }
    }
  }

  /** Bytes held back waiting for the rest of a frame. For leak assertions. */
  get pendingBytes(): number {
    return this.buffer.length;
  }
}

function parseContentLength(header: string): number | null {
  for (const line of header.split("\r\n")) {
    const match = /^content-length:\s*(\d+)\s*$/i.exec(line);
    if (match) {
      const value = Number(match[1]);
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
  }
  return null;
}

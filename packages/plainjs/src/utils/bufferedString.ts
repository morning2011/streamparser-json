export interface StringBuilder {
  byteLength: number;
  appendChar: (char: number) => void;
  appendBuf: (buf: Uint8Array, start?: number, end?: number) => void;
  reset: () => void;
  toString: () => string;
}

/**
 * Accumulates a string token as a JavaScript string.
 *
 * This is the default (when `stringBufferSize` is not set or is <= 4) and is
 * the fastest option for the short strings and keys that dominate real JSON.
 *
 * Pieces appended since the last {@linkcode toString} call are kept in
 * `pending` and only folded into `string` when a snapshot is requested. A
 * streaming parser with `emitPartialTokens` calls `toString` once per chunk
 * while a long string is open; folding only the new pieces keeps the total
 * work linear instead of re-joining the whole accumulated string on every
 * partial emission (which was O(n^2) and made 1 MB strings take seconds).
 *
 * Note: `appendBuf` receives spans that never cut through a UTF-8 character;
 * the tokenizer carries split multi-byte sequences across `write` calls and
 * only hands complete characters to the builder.
 */
export class NonBufferedString implements StringBuilder {
  private decoder = new TextDecoder("utf-8");
  private pending: string[] = [];
  private string = "";
  public byteLength = 0;

  public appendChar(char: number): void {
    this.pending.push(String.fromCharCode(char));
    this.byteLength += 1;
  }

  public appendBuf(buf: Uint8Array, start = 0, end: number = buf.length): void {
    this.pending.push(this.decoder.decode(buf.subarray(start, end)));
    this.byteLength += end - start;
  }

  public reset(): void {
    this.pending = [];
    this.string = "";
    this.byteLength = 0;
  }

  public toString(): string {
    if (this.pending.length > 0) {
      this.string += this.pending.join("");
      this.pending = [];
    }
    return this.string;
  }
}

/**
 * Accumulates the token's bytes into a fixed-size `Uint8Array` and only
 * decodes them once the buffer is full (or a snapshot is requested).
 *
 * Enabled through the tokenizer's `stringBufferSize`/`numberBufferSize`
 * options. It bounds the decode-batch size for very large tokens and avoids
 * copying spans larger than the working buffer.
 */
export class BufferedString implements StringBuilder {
  private decoder = new TextDecoder("utf-8");
  private buffer: Uint8Array;
  private bufferOffset = 0;
  private string = "";
  public byteLength = 0;

  public constructor(bufferSize: number) {
    this.buffer = new Uint8Array(bufferSize);
  }

  public appendChar(char: number): void {
    if (this.bufferOffset >= this.buffer.length) this.flushStringBuffer();
    this.buffer[this.bufferOffset++] = char;
    this.byteLength += 1;
  }

  public appendBuf(buf: Uint8Array, start = 0, end: number = buf.length): void {
    const size = end - start;
    if (size <= 0) return;

    if (this.bufferOffset + size > this.buffer.length) this.flushStringBuffer();

    if (size > this.buffer.length) {
      // The span is larger than the working buffer (e.g. a whole network chunk
      // delivered as one run): decode it straight into the accumulated string
      // instead of copying it in, where `Uint8Array.set` would overflow. The
      // tokenizer only appends complete-character spans, so decoding the span
      // on its own cannot cut through a character.
      this.string += this.decoder.decode(buf.subarray(start, end));
      this.byteLength += size;
      return;
    }

    this.buffer.set(buf.subarray(start, end), this.bufferOffset);
    this.bufferOffset += size;
    this.byteLength += size;
  }

  private flushStringBuffer(): void {
    if (this.bufferOffset === 0) return;
    this.string += this.decoder.decode(
      this.buffer.subarray(0, this.bufferOffset),
    );
    this.bufferOffset = 0;
  }

  public reset(): void {
    this.string = "";
    this.bufferOffset = 0;
    this.byteLength = 0;
  }

  public toString(): string {
    this.flushStringBuffer();
    return this.string;
  }
}

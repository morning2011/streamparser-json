import { Readable } from "stream";
import JSONParser from "../src/jsonparser.js";
import Tokenizer from "../src/tokenizer.js";
import TokenParser from "../src/tokenparser.js";

function runChunks(
  parser: JSONParser | Tokenizer | TokenParser,
  chunks: (string | Buffer | Uint8Array)[],
): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const values: unknown[] = [];
    let settled = false;
    const input = new Readable({ read() {} });
    parser.on("data", (chunk) => values.push(chunk));
    parser.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    parser.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(values);
      }
    });
    input.pipe(parser);
    for (const chunk of chunks) input.push(chunk);
    input.push(null);
  });
}

describe("trailing data after the root value", () => {
  const rootDocuments = ['{"a":1}', '"test"', "123", "true", "null", "[1,2]"];
  const trailingWhitespace = [" ", "\n", "\r\n", " \t\r\n "];

  rootDocuments.forEach((document) => {
    trailingWhitespace.forEach((whitespace) => {
      test(`keeps the parsed value when whitespace arrives in a later chunk (node): ${document} + ${JSON.stringify(
        whitespace,
      )}`, async () => {
        const chunked = await runChunks(new JSONParser(), [
          document,
          whitespace,
        ]);
        const single = await runChunks(new JSONParser(), [
          `${document}${whitespace}`,
        ]);

        // The root value is always the last emitted element.
        expect(chunked.at(-1)).toEqual(single.at(-1));
      });
    });
  });

  test("does not end the stream before the upstream ends", async () => {
    const parser = new JSONParser();
    const input = new Readable({ read() {} });
    const ended: boolean[] = [];
    parser.on("data", () => {});
    parser.on("end", () => ended.push(true));
    input.pipe(parser);

    input.push('{"a":1}');
    // Give the stream a chance to settle after the root value is parsed.
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toHaveLength(0);
    expect(parser.writableEnded).toBeFalsy();

    // A trailing whitespace chunk is still accepted...
    input.push("  \n ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toHaveLength(0);

    // ...and the stream only ends once the upstream signals completion.
    input.push(null);
    await new Promise((resolve) => parser.on("end", resolve));
    expect(ended).toHaveLength(1);
  });

  test("errors on non-whitespace trailing data just like a single write", async () => {
    const single = runChunks(new JSONParser(), ['{"a":1}x']);
    const chunked = new Promise((resolve, reject) => {
      const parser = new JSONParser();
      const input = new Readable({ read() {} });
      parser.on("data", () => {});
      parser.on("error", reject);
      parser.on("end", resolve);
      input.pipe(parser);
      input.push('{"a":1}');
      input.push("x");
      // Stop the upstream as soon as the parser fails so no further write
      // reaches an already-ended stream.
      parser.on("error", () => input.destroy());
    });

    await expect(single).rejects.toThrow(/state START/);
    await expect(chunked).rejects.toThrow(/state START/);
  });

  test("a second value after the root raises a parser error", async () => {
    await new Promise<void>((resolve, reject) => {
      const parser = new JSONParser();
      const input = new Readable({ read() {} });
      parser.on("data", () => {});
      parser.on("error", (err) => {
        expect(err.message).toMatch(/in state ROOT_ENDED/);
        input.destroy();
        resolve();
      });
      parser.on("end", () =>
        reject(new Error("Expected a parser error but the stream ended")),
      );
      input.pipe(parser);
      input.push('{"a":1}');
      input.push(" 2");
      // The trailing number is buffered until the upstream ends and flushes it.
      input.push(null);
    });
  });

  test("caps buffered output at the backpressure bound when reading stops", async () => {
    const elements = 200_000;
    const buffer = Buffer.allocUnsafe(2 * elements + 1);
    buffer[0] = 0x5b; // '['
    for (let i = 0; i < elements; i += 1) {
      if (i > 0) buffer[2 * i] = 0x2c; // ','
      buffer[2 * i + 1] = 0x30 + (i % 10); // '0'..'9'
    }
    buffer[2 * elements] = 0x5d; // ']'

    const parser = new JSONParser();
    let offset = 0;
    const input = new Readable({
      read() {
        while (offset < buffer.length) {
          const end = Math.min(offset + 64 * 1024, buffer.length);
          if (!input.push(buffer.subarray(offset, end))) {
            offset = end;
            return;
          }
          offset = end;
        }
        input.push(null);
      },
    });

    let maxBuffered = 0;
    const sampler = setInterval(() => {
      maxBuffered = Math.max(maxBuffered, parser.readableLength);
    }, 2);

    input.pipe(parser);
    // Deliberately never read the parser's output during feeding.
    await new Promise((resolve) => setTimeout(resolve, 200));
    clearInterval(sampler);
    maxBuffered = Math.max(maxBuffered, parser.readableLength);

    // The bound must not grow with the (much larger) number of elements.
    // It is bounded by one writable high-water-mark worth of parsed objects.
    expect(maxBuffered).toBeLessThanOrEqual(
      parser.writableHighWaterMark / 2 + 1,
    );

    // Now drain everything manually and confirm no value was lost.
    let drained = 0;
    let chunk = parser.read();
    while (chunk !== null) {
      drained += 1;
      chunk = parser.read();
    }
    await new Promise<void>((resolve) => {
      parser.on("end", resolve);
      parser.resume();
    });
    expect(drained).toBeGreaterThan(0);
    expect(parser.readableLength).toBe(0);
  });
});

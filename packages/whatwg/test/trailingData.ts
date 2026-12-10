import JSONParser from "../src/jsonparser.js";

function runChunks(
  parser: JSONParser,
  chunks: (string | Uint8Array)[],
): Promise<unknown[]> {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return drain(stream.pipeThrough(parser));
}

async function drain(readable: ReadableStream): Promise<unknown[]> {
  const values: unknown[] = [];
  const reader = readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    values.push(value);
  }
  return values;
}

function isPlainObject(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

describe("trailing data after the root value", () => {
  const rootDocuments = ['{"a":1}', '"test"', "123", "true", "null", "[1,2]"];
  const trailingWhitespace = [" ", "\n", "\r\n", " \t\r\n "];

  rootDocuments.forEach((document) => {
    trailingWhitespace.forEach((whitespace) => {
      test(`keeps the parsed value when whitespace arrives in a later chunk (whatwg): ${document} + ${JSON.stringify(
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

  test("does not close the readable before the writable closes", async () => {
    let enqueueSecondChunk: (() => void) | undefined;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue('{"a":1}');
        enqueueSecondChunk = () => {
          controller.enqueue("  \n ");
          controller.close();
        };
      },
    });

    const readable = stream.pipeThrough(new JSONParser());
    const reader = readable.getReader();

    // Read every emitted value up to and including the root object.
    let first;
    do {
      first = await reader.read();
    } while (!first.done && !isPlainObject(first.value.value));
    expect(first.done).toBeFalsy();
    expect(first.value.value).toEqual({ a: 1 });

    // No further chunk and no close yet: the readable must not be done either.
    const pending = reader.read();
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBeFalsy();

    enqueueSecondChunk!();
    const next = await pending;
    expect(next.done).toBeTruthy();
  });

  test("errors on non-whitespace trailing data just like a single write", async () => {
    const single = runChunks(new JSONParser(), ['{"a":1}x']);
    const chunked = runChunks(new JSONParser(), ['{"a":1}', "x"]);

    await expect(single).rejects.toThrow(/state START/);
    await expect(chunked).rejects.toThrow(/state START/);
  });

  test("a second value after the root raises a parser error", async () => {
    await expect(
      runChunks(new JSONParser(), ['{"a":1}', " 2"]),
    ).rejects.toThrow(/in state ROOT_ENDED/);
  });
});

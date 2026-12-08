import JSONParser from "../src/jsonparser.js";

/**
 * Regression tests for incremental string parsing.
 *
 * A JSON document may arrive in network chunks cut at arbitrary byte
 * boundaries, including in the middle of a multi-byte UTF-8 character. These
 * tests guarantee that:
 *  - the final value is always identical to parsing the whole document at once;
 *  - every partial string/key delivered with `partial: true` is made of complete
 *    characters and is a correct prefix of the final value;
 *  - partial values keep being delivered at every chunk boundary (frequency is
 *    not coalesced away);
 *  - the incremental snapshots stay linear-time for very long strings.
 */

const encoder = new TextEncoder();

function toChunks(text: string, chunkSize: number): Uint8Array[] {
  const bytes = encoder.encode(text);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
  }
  return chunks;
}

function randomChunks(
  text: string,
  seed: number,
  minSize: number,
  maxSize: number,
): Uint8Array[] {
  const bytes = encoder.encode(text);
  let state = seed >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const chunks: Uint8Array[] = [];
  let i = 0;
  while (i < bytes.length) {
    const size = minSize + Math.floor(random() * (maxSize - minSize + 1));
    chunks.push(bytes.subarray(i, Math.min(i + size, bytes.length)));
    i += size;
  }
  return chunks;
}

interface RecordedEvent {
  partial: boolean;
  value: unknown;
  key: unknown;
  stackKeys: unknown[];
}

function parseChunks(chunks: Uint8Array[]): {
  events: RecordedEvent[];
  errors: Error[];
} {
  const parser = new JSONParser({
    emitPartialTokens: true,
    emitPartialValues: true,
  });
  const events: RecordedEvent[] = [];
  const errors: Error[] = [];
  parser.onError = (err) => errors.push(err);
  parser.onValue = (info) => {
    events.push({
      partial: info.partial === true,
      value: info.value,
      key: info.key,
      stackKeys: (info.stack ?? []).map((element) => element.key),
    });
  };
  for (const chunk of chunks) parser.write(chunk);
  return { events, errors };
}

function walkExpected(
  root: unknown,
  segments: unknown[],
): { value: unknown } | { missing: true } {
  let current: unknown = root;
  for (const segment of segments) {
    if (segment === undefined || segment === null) continue;
    if (Array.isArray(current)) {
      current = current[segment as number];
    } else if (current !== null && typeof current === "object") {
      current = (current as Record<string, unknown>)[String(segment)];
    } else {
      return { missing: true };
    }
    if (current === undefined) return { missing: true };
  }
  return { value: current };
}

function endsAtCharacterBoundary(value: string): boolean {
  if (value.length === 0) return true;
  const lastCodeUnit = value.charCodeAt(value.length - 1);
  // A trailing high surrogate means a surrogate pair was cut in half.
  return !(lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff);
}

/**
 * Asserts the end-to-end result and every partial event for a document that is
 * small enough to check each prefix directly.
 */
function expectCorrectIncrementalParse(
  text: string,
  chunks: Uint8Array[],
): void {
  const expected = JSON.parse(text) as unknown;
  const { events, errors } = parseChunks(chunks);

  expect(errors).toEqual([]);

  let rootValue: unknown;
  let rootEmitted = false;
  for (const event of events) {
    const pathSegments = [...event.stackKeys, event.key];

    if (!event.partial) {
      if (event.key === undefined && event.stackKeys.length === 0) {
        rootValue = event.value;
        rootEmitted = true;
      } else {
        const resolved = walkExpected(expected, pathSegments);
        if (!("missing" in resolved)) {
          expect(event.value).toEqual(resolved.value);
        }
      }
      continue;
    }

    if (typeof event.value === "string") {
      const partial = event.value;
      expect(partial).not.toContain("�");
      expect(endsAtCharacterBoundary(partial)).toBe(true);

      const resolved = walkExpected(expected, pathSegments);
      if (!("missing" in resolved) && typeof resolved.value === "string") {
        expect(resolved.value.startsWith(partial)).toBe(true);
      }
    } else if (typeof event.key === "string") {
      // A key being typed incrementally must be a prefix of one of the real
      // keys of the parent object.
      const parent = walkExpected(expected, event.stackKeys);
      if (
        !("missing" in parent) &&
        parent.value !== null &&
        typeof parent.value === "object" &&
        !Array.isArray(parent.value)
      ) {
        const keys = Object.keys(parent.value as Record<string, unknown>);
        expect(keys.some((key) => key.startsWith(event.key as string))).toBe(
          true,
        );
      }
      expect(event.key).not.toContain("�");
    }
  }

  expect(rootEmitted).toBe(true);
  expect(rootValue).toEqual(expected);
}

const chinesePhrase = "中文测试字符串内容";

const documents: Record<string, string> = {
  chineseObject: JSON.stringify({
    中文键名: chinesePhrase.repeat(10),
    另一个键: "值" + chinesePhrase.repeat(5),
    nested: { 键: "😀🎉" + chinesePhrase },
  }),
  mixedEmoji: JSON.stringify({
    e: "😀🎉中文" + "a".repeat(50) + "😀",
    ascii: "Hello, world!",
  }),
  unicodeEscapes:
    '{"u":"\\u4e2d\\u6587","pair":"\\uD83D\\uDE00","escaped":"a\\nb\\t\\"c\\\\d\\/e"}',
  singleChineseString: JSON.stringify(chinesePhrase.repeat(20)),
  eclecticBytes: JSON.stringify("Aж文𠜱B" + chinesePhrase + "x".repeat(30)),
  chineseKeys: JSON.stringify({
    αβγ: 1,
    中文键: 2,
    "😀key": 3,
    复杂键名: [1, 2, { 内层: "值" }],
  }),
};

const splitSizes = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 16, 24, 31, 32, 63, 64, 100, 256, 1024,
];

describe("incremental strings", () => {
  describe("byte-split correctness", () => {
    for (const [name, text] of Object.entries(documents)) {
      for (const size of splitSizes) {
        test(`${name} split into ${size}-byte chunks yields the whole-document value and valid prefixes`, () => {
          expectCorrectIncrementalParse(text, toChunks(text, size));
        });
      }

      for (const seed of [1, 42, 12345, 999]) {
        test(`${name} random 1-5 byte splits (seed ${seed})`, () => {
          expectCorrectIncrementalParse(text, randomChunks(text, seed, 1, 5));
        });
      }
    }

    test("every possible two-way split of an eclectic UTF-8 buffer", () => {
      const buffer = new Uint8Array([
        0x41, // A
        0xd0,
        0xb6, // ж (2 bytes)
        0xe6,
        0x96,
        0x87, // 文 (3 bytes)
        0xf0,
        0xa0,
        0x9c,
        0xb1, // 𠜱 (4 bytes)
        0x42, // B
      ]);
      for (let i = 0; i < buffer.length; i += 1) {
        const first = buffer.slice(0, i);
        const second = buffer.slice(i);
        const chunks: Uint8Array[] = [];
        const openQuote = encoder.encode('"');
        const closeQuote = encoder.encode('"');
        chunks.push(openQuote, first, second, closeQuote);
        const { events, errors } = parseChunks(chunks);
        expect(errors).toEqual([]);
        const root = events.filter(
          (e) => !e.partial && e.key === undefined && e.stackKeys.length === 0,
        );
        expect(root).toHaveLength(1);
        expect(root[0]?.value).toEqual("Aж文𠜱B");
      }
    });
  });

  describe("partial delivery frequency", () => {
    test("long ASCII string at 1KB chunks emits a partial for essentially every chunk", () => {
      const text = '{"s":"' + "a".repeat(100 * 1024) + '"}';
      const chunks = toChunks(text, 1024);
      const { events, errors } = parseChunks(chunks);
      expect(errors).toEqual([]);
      const stringPartials = events.filter(
        (e) => e.partial && typeof e.value === "string" && e.key === "s",
      );
      // 100 KB / 1 KB ~= 100 content chunks; every ASCII chunk ends inside
      // the string, so the delivery count must stay close to the chunk count.
      expect(stringPartials.length).toBeGreaterThanOrEqual(chunks.length - 4);
      for (const event of stringPartials) {
        expect(endsAtCharacterBoundary(event.value as string)).toBe(true);
      }
    });

    test("long Chinese string at 1KB chunks keeps emitting complete-character prefixes", () => {
      const text = '{"s":"' + "中".repeat(33333) + '"}';
      const chunks = toChunks(text, 1024);
      const expected = JSON.parse(text) as { s: string };
      const { events, errors } = parseChunks(chunks);
      expect(errors).toEqual([]);
      const stringPartials = events.filter(
        (e) => e.partial && typeof e.value === "string" && e.key === "s",
      );
      expect(stringPartials.length).toBeGreaterThan(20);
      let previous = "";
      for (const event of stringPartials) {
        const partial = event.value as string;
        expect(expected.s.startsWith(partial)).toBe(true);
        expect(partial.startsWith(previous)).toBe(true);
        expect(endsAtCharacterBoundary(partial)).toBe(true);
        previous = partial;
      }
    });

    test("the documented chunk-array partial sequence is unchanged", () => {
      const parser = new JSONParser({
        emitPartialTokens: true,
        emitPartialValues: true,
      });
      const partialValues: unknown[] = [];
      parser.onValue = (info) => {
        if (info.partial && typeof info.value === "string")
          partialValues.push(info.value);
      };
      for (const chunk of ['"a', "bc", '"']) parser.write(chunk);
      expect(partialValues).toEqual(["a", "abc"]);

      const keyParser = new JSONParser({
        emitPartialTokens: true,
        emitPartialValues: true,
      });
      const keySequence: unknown[] = [];
      keyParser.onValue = (info) => {
        if (
          info.partial &&
          typeof info.key === "string" &&
          info.value === undefined
        ) {
          keySequence.push(info.key);
        }
      };
      for (const chunk of ['{ "fo', "o", '"', ":", '"ba', "r", '" }']) {
        keyParser.write(chunk);
      }
      // Progressive key prefixes plus the full key re-emitted once the
      // closing quote completes the key token (existing delivery contract).
      expect(keySequence).toEqual(["fo", "foo", "foo"]);
    });
  });

  describe("performance with partial output enabled", () => {
    jest.setTimeout(30000);

    function bestParseTime(
      text: string,
      chunkSize: number,
      runs: number,
    ): number {
      const chunks = toChunks(text, chunkSize);
      let best = Number.POSITIVE_INFINITY;
      for (let run = 0; run < runs; run += 1) {
        const parser = new JSONParser({
          emitPartialTokens: true,
          emitPartialValues: true,
        });
        parser.onValue = () => {
          /* consume */
        };
        const start = performance.now();
        for (const chunk of chunks) parser.write(chunk);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    }

    test("1MB ASCII string in 1KB chunks parses within 200ms", () => {
      const text = '{"s":"' + "a".repeat(1024 * 1024) + '"}';
      const best = bestParseTime(text, 1024, 3);
      expect(best).toBeLessThan(200);
    });

    test("1MB Chinese string in 1KB chunks parses within 300ms", () => {
      const text = '{"s":"' + "中".repeat(333333) + '"}';
      const best = bestParseTime(text, 1024, 3);
      expect(best).toBeLessThan(300);
    });

    test("8MB Chinese-dense document in 64KB chunks parses within 500ms", () => {
      const unit =
        '{"键":"' +
        "中文密集内容".repeat(20) +
        '","值":"' +
        "数据".repeat(30) +
        '"},';
      const unitBytes = encoder.encode(unit).length;
      const unitCount = Math.ceil((8 * 1024 * 1024 - 4096) / unitBytes);
      const text =
        '{"items":[' + unit.repeat(unitCount) + '{"键":"尾","值":"结束"}]}';
      expect(encoder.encode(text).length).toBeGreaterThan(
        8 * 1024 * 1024 - 5000,
      );
      const best = bestParseTime(text, 64 * 1024, 3);
      expect(best).toBeLessThan(500);
    });
  });
});

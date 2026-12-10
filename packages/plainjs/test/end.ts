import { runJSONParserTest } from "./utils/testRunner.js";
import JSONParser from "../src/jsonparser.js";

describe("end", () => {
  test("should fail if writing after ending", async () => {
    const p = new JSONParser({ separator: "" });

    await runJSONParserTest(p, ['"test"']);

    try {
      await runJSONParserTest(p, ['"test"']);
      fail("Expected to fail!");
    } catch {
      // Expected error
    }
  });

  const rootValues = ["2 2", "2.33456{}", "{}{}{}"].map(
    (value) => value.split(/[ {]/)[0],
  );

  rootValues.forEach((value) => {
    test(`should not auto-end after the root value but wait for upstream end: ${value}`, () => {
      const p = new JSONParser();
      p.onValue = () => {
        /* Do nothing */
      };

      // Parsing the root value doesn't end the parser on its own. Ending is
      // driven by the upstream explicitly calling end().
      p.write(value);
      expect(p.isEnded).toBeFalsy();

      p.end();
      expect(p.isEnded).toBeTruthy();
    });
  });

  const trailingJunkValues = ["2 2", "2.33456{}", "{}{}{}"];

  trailingJunkValues.forEach((value) => {
    test(`should error on data after the root value just like a single write: ${value}`, () => {
      const p = new JSONParser();
      p.onValue = () => {
        /* Do nothing */
      };
      p.onError = (err) => expect(err).toBeInstanceOf(Error);

      p.write(value);
    });
  });

  const numberValues = [
    "0",
    "2",
    "2.33456",
    "2.33456e+1",
    "-2",
    "-2.33456",
    "-2.33456e+1",
  ];

  numberValues.forEach((numberValue) => {
    test(`should emit numbers if ending on a valid number: ${numberValue}`, async () => {
      const p = new JSONParser({ separator: "" });

      await runJSONParserTest(p, [numberValue], ({ value }) =>
        expect(value).toEqual(JSON.parse(numberValue)),
      );
      p.end();

      expect(p.isEnded).toBeTruthy();
    });
  });

  const endingFailingValues = [
    "2.",
    "2.33456e",
    "2.33456e+",
    '"asdfasd',
    "tru",
    '"fa',
    '"nul',
    "{",
    "[",
    '{ "a":',
    '{ "a": { "b": 1, ',
    '{ "a": { "b": 1, "c": 2, "d": 3, "e": 4 }',
  ];

  endingFailingValues.forEach((value) => {
    test(`should fail if ending in the middle of parsing: ${value}`, async () => {
      const p = new JSONParser();

      try {
        await runJSONParserTest(p, [value]);
        p.end();
        fail(`Expected to fail on value "${value}"`);
      } catch {
        // Expected error
      }
    });
  });

  test("should not fail if ending waiting for a separator", async () => {
    const separator = "\n";
    const p = new JSONParser({ separator });

    await runJSONParserTest(p, ["1", separator, "2"]);
    p.end();

    expect(p.isEnded).toBeTruthy();
  });
});

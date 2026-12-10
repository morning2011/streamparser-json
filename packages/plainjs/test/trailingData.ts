import JSONParser from "../src/jsonparser.js";
import Tokenizer from "../src/tokenizer.js";
import TokenParser from "../src/tokenparser.js";
import TokenType from "../src/utils/types/tokenType.js";

describe("trailing data after the root value", () => {
  const rootDocuments = ['{"a":1}', '"test"', "123", "true", "null", "[1,2]"];
  const trailingWhitespace = [" ", "\n", "\r\n", " \t\r\n "];

  rootDocuments.forEach((document) => {
    trailingWhitespace.forEach((whitespace) => {
      test(`keeps the parsed value when whitespace is written after the root: ${document} + ${JSON.stringify(
        whitespace,
      )}`, () => {
        const chunked: unknown[] = [];
        const chunkedParser = new JSONParser();
        chunkedParser.onValue = ({ value }) => chunked.push(value);
        chunkedParser.write(document);
        chunkedParser.write(whitespace);
        chunkedParser.end();

        const single: unknown[] = [];
        const singleParser = new JSONParser();
        singleParser.onValue = ({ value }) => single.push(value);
        singleParser.write(`${document}${whitespace}`);
        singleParser.end();

        // The root value is always the last emitted element.
        expect(chunked.at(-1)).toEqual(single.at(-1));
        expect(chunkedParser.isEnded).toBeTruthy();
        expect(singleParser.isEnded).toBeTruthy();
      });
    });
  });

  test("does not end the parser when the root value is parsed but stays ready for more writes", () => {
    const p = new JSONParser();
    p.onValue = () => {
      /* Do nothing */
    };

    p.write('{"a":1}');
    expect(p.isEnded).toBeFalsy();

    p.write("  \n ");
    expect(p.isEnded).toBeFalsy();

    p.end();
    expect(p.isEnded).toBeTruthy();
  });

  test("end() is idempotent once the parser has ended", () => {
    const p = new JSONParser();
    p.onValue = () => {
      /* Do nothing */
    };

    p.write('{"a":1}');
    p.write(" ");
    p.end();
    expect(p.isEnded).toBeTruthy();

    // A second end() must not raise even though whitespace arrived post-root.
    expect(() => p.end()).not.toThrow();
    expect(p.isEnded).toBeTruthy();
  });

  test("errors on non-whitespace trailing data just like a single write", () => {
    const errors: string[] = [];

    const singleParser = new JSONParser();
    singleParser.onValue = () => {
      /* Do nothing */
    };
    singleParser.onError = (err) => errors.push(err.message);
    singleParser.write('{"a":1}x');

    const chunkedParser = new JSONParser();
    chunkedParser.onValue = () => {
      /* Do nothing */
    };
    chunkedParser.onError = (err) => errors.push(err.message);
    chunkedParser.write('{"a":1}');
    chunkedParser.write("x");

    expect(errors).toHaveLength(2);
    for (const message of errors) {
      expect(message).toMatch(/state START/);
    }
  });

  test("a second value after the root raises a parser error", () => {
    const errors: Error[] = [];
    const p = new JSONParser();
    p.onValue = () => {
      /* Do nothing */
    };
    p.onError = (err) => errors.push(err);

    p.write('{"a":1}');
    p.write(" 2");
    p.end();

    // The buffered number flushes at end() and collides with the completed
    // root value.
    expect(errors[0].message).toMatch(/in state ROOT_ENDED/);
  });

  test("the tokenizer tolerates whitespace after ending and ignores repeated end", () => {
    const tokenizer = new Tokenizer();
    tokenizer.onToken = () => {
      /* Do nothing */
    };

    tokenizer.write('"test"');
    tokenizer.end();
    expect(tokenizer.isEnded).toBeTruthy();

    expect(() => tokenizer.write("  \n ")).not.toThrow();
    expect(() => tokenizer.end()).not.toThrow();
  });

  test("the token parser ignores whitespace tokens once the root value is done", () => {
    const tokenParser = new TokenParser();
    tokenParser.onValue = () => {
      /* Do nothing */
    };

    tokenParser.write({ token: TokenType.TRUE, value: true });
    tokenParser.write({
      token: TokenType.SEPARATOR,
      value: "  \n ",
    });
    expect(tokenParser.isEnded).toBeFalsy();

    tokenParser.end();
    expect(tokenParser.isEnded).toBeTruthy();
  });
});

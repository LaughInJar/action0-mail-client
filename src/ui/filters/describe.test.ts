import { describe, expect, it } from "vitest";
import { textOf, valuesOf } from "./describe";

describe("a condition's field", () => {
  it("separates values with commas, except inside quotes", () => {
    expect(valuesOf(" a@x.at, b@y.at ,, ")).toEqual(["a@x.at", "b@y.at"]);
    expect(valuesOf('"Hello, world", sale')).toEqual(["Hello, world", "sale"]);
    expect(valuesOf('"say ""hi"", Bob"')).toEqual(['say "hi", Bob']);
    // Not all in quotes: they're part of the value.
    expect(valuesOf('the "red, wine" list, beer')).toEqual([
      'the "red, wine" list',
      "beer",
    ]);
    expect(valuesOf('""')).toEqual([]);
  });

  it("takes a quote without its partner as a plain character", () => {
    expect(valuesOf('5" display, lamp')).toEqual(['5" display', "lamp"]);
  });

  it("takes the quotes phones and Macs type by themselves", () => {
    expect(valuesOf("„Hello, world“, “a, b” , »c, d«")).toEqual([
      "Hello, world",
      "a, b",
      "c, d",
    ]);
    expect(valuesOf("„Hello, world“, sale", true)).toEqual([
      '"Hello, world"',
      "sale",
    ]);
    // Without a comma they may belong to the value.
    expect(valuesOf("Das „Extra“, „Neu“")).toEqual(["Das „Extra“", "„Neu“"]);
    expect(valuesOf(textOf(["„a, b“"]))).toEqual(["„a, b“"]);
  });

  it("keeps Gmail's quotes, which mean the exact phrase", () => {
    expect(valuesOf('"red wine", "a, b", beer', true)).toEqual([
      '"red wine"',
      '"a, b"',
      "beer",
    ]);
    expect(textOf(['"red wine"', "Hello, world"], true)).toBe(
      '"red wine", "Hello, world"',
    );
  });

  it("shows values so that they're read back the same", () => {
    const values = [
      "Hello, world",
      "sale",
      'say "hi"',
      '"quoted"',
      '5" display',
      'a "b, c',
    ];
    expect(textOf(values)).toBe(
      '"Hello, world", sale, say "hi", """quoted""", "5"" display", "a ""b, c"',
    );
    expect(valuesOf(textOf(values))).toEqual(values);
  });
});

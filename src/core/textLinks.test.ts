import { describe, expect, it } from "vitest";
import { textParts } from "./textLinks";

/** The links in a text: what's shown and where it leads. */
const links = (text: string) =>
  textParts(text).flatMap(({ text: shown, href }) =>
    href === undefined ? [] : [[shown, href]],
  );

describe("textParts", () => {
  it("finds web and mail addresses and keeps the text around them", () => {
    const text =
      "See https://example.org/a?b=1&c=2#d or www.example.com,\nor write to anna@example.org.";
    expect(textParts(text)).toEqual([
      { text: "See " },
      {
        text: "https://example.org/a?b=1&c=2#d",
        href: "https://example.org/a?b=1&c=2#d",
      },
      { text: " or " },
      { text: "www.example.com", href: "https://www.example.com/" },
      { text: ",\nor write to " },
      { text: "anna@example.org", href: "mailto:anna@example.org" },
      { text: "." },
    ]);
    expect(
      textParts(text)
        .map((part) => part.text)
        .join(""),
    ).toBe(text);
  });

  it.each([
    ["(see https://example.org/a)", "https://example.org/a"],
    [
      "https://en.wikipedia.org/wiki/Como_(city)",
      "https://en.wikipedia.org/wiki/Como_(city)",
    ],
    ["<https://example.org/a>", "https://example.org/a"],
    ["„https://example.org/a“", "https://example.org/a"],
    ["https://example.org/a…", "https://example.org/a"],
    ["*https://example.org/a*!", "https://example.org/a"],
    ["https://example.org/a_b/.", "https://example.org/a_b/"],
    ["mailto:anna@example.org", "mailto:anna@example.org"],
  ])("ends the address in %s where it ends", (text, shown) => {
    expect(links(text).map(([part]) => part)).toEqual([shown]);
  });

  it("makes links of nothing else", () => {
    for (const text of [
      "Hello world.",
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "https://",
      "http://[broken",
      "www.example",
      "a@b",
      "@anna",
      "version 1.2.3",
    ])
      expect(links(text), text).toEqual([]);
  });

  it("copes with a lot of text", () => {
    const text = `${"a.".repeat(100_000)} ${"x@".repeat(50_000)} ${"(".repeat(50_000)}`;
    const start = performance.now();
    textParts(text);
    textParts(`https://example.org/${")".repeat(200_000)}`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

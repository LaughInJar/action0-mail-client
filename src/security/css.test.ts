// @vitest-environment node
import { describe, expect, it } from "vitest";
import { filterCss } from "./css";

const blocked = (css: string) => filterCss(css, { allowRemoteImages: false });
const allowed = (css: string) => filterCss(css, { allowRemoteImages: true });

describe("filterCss", () => {
  it.each([
    ".a { color: red; margin: -1.5em auto 0 }",
    "@media (min-width: 600px) and (width<=80em) { .a > b { width: calc(100% - 2px) } }",
    "a:not([href^=\"https://x.example\"])::after { content: '' }".replaceAll(
      "'",
      '"',
    ),
    '.logo { font-family: "Segoe UI", Arial; background: url("data:image/png;base64,AA//BB==") }',
    "td { mso-line-height-rule: exactly; color: #0a0; width: 50% !important }",
  ])("leaves harmless CSS alone: %s", (css) => {
    expect(blocked(css)).toEqual({ css, remote: false });
  });

  it.each([
    "a{background:url(https://t.example/x)}",
    "a{background:url( '//t.example/x' )}",
    "a{background:URL(\\68ttps://t.example/x)}",
    "a{background:\\000075\\72 l(https://t.example/x)}",
    'a{background:image-set("https://t.example/x" 1x)}',
    'a{background:src("https://t.example/x")}',
    'a{--x:"https://t.example/x";background:image-set(var(--x) 1x)}',
    // Places where a sloppy reader would lose track of strings and comments.
    'a{width:1url(data:/*) "*/ );background:url(https://t.example/x);"}',
    'a{content:"\\\n";background:url(https://t.example/x)}',
    'a{content:"\n;background:url(https://t.example/x);content:""}',
    "a{b:url(data:x y);background:url(https://t.example/x)}",
    "<!--url(https://t.example/x)-->url(https://t.example/x)",
    "a{b:\u00d7url(https://t.example/x)}",
    "@import 'https://t.example/x';",
    "@\\69mport url(https://t.example/x) screen;",
    "@import{background:url(https://t.example/x)}",
    "@font-face{font-family:X;src:url(https://t.example/x)}",
  ])("lets no address through: %s", (css) => {
    const result = blocked(css);
    expect(result.css).not.toMatch(/t\.example/);
    expect(result.remote || css.includes("\u00d7")).toBe(true);
  });

  it("keeps remote pictures if they're allowed, never style sheets and fonts", () => {
    expect(
      allowed(
        `@import url(https://t.example/a.css); a{background:url(https://t.example/x)}
@font-face{font-family:X;src:local("X"),url(https://t.example/f)} b{}`,
      ).css,
    ).toBe('  a{background:url("https://t.example/x")}\n  b{}');
  });

  it("keeps the rest of the declarations and rules", () => {
    expect(
      blocked("a{color:red;background:url(https://t.example/x);margin:0}b{}")
        .css,
    ).toBe("a{color:red;background: none ;margin:0}b{}");
    expect(blocked("a{b:c@import 'x'}d{e:f}").css).toBe("a{b:c }d{e:f}");
  });

  it("writes strings so that nothing can end early", () => {
    expect(blocked("a{content:'</style>\"\\a'}").css).toBe(
      'a{content:"\\3c /style>\\22 \\a "}',
    );
  });

  it("copes with CSS that ends in the middle, and with a lot of it", () => {
    for (const css of [
      "a{b:url(",
      'a{b:"',
      "a{b:url('x",
      "@import",
      "\\",
      "/*",
    ])
      expect(() => blocked(css)).not.toThrow();
    const many = "@font-face{url(".repeat(20_000) + "@import (".repeat(20_000);
    const started = performance.now();
    blocked(many);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

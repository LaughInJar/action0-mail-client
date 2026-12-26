// @vitest-environment node
import { describe, expect, it } from "vitest";
import { filterCss, fixViewportHeights, scopeCss } from "./css";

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

describe("fixViewportHeights", () => {
  it("takes a window of 600 pixels for heights", () => {
    expect(
      fixViewportHeights(
        "a{height:100vh;margin:-2.5svh .5DVH;top:calc(100lvh - 10px);width:10vmax}",
      ),
    ).toBe(
      "a{height:600px;margin:-15px 3px;top:calc(600px - 10px);width:10vw}",
    );
  });

  it("leaves everything else as it is", () => {
    const css = `.w100vh { background: url("a100vh.png"); width: 100vw; height: 5vmin }`;
    expect(fixViewportHeights(css)).toBe(css);
    const text = 'a::after { content: "100vh"; }';
    expect(fixViewportHeights(text)).toBe(text);
  });
});

describe("scopeCss", () => {
  const scoped = (css: string) =>
    scopeCss(css, ".q").replace(/\s+/g, " ").trim();

  it("limits every selector to the element", () => {
    expect(
      scoped("p, td > a:hover { color: red; mso-line-height-rule: exactly }"),
    ).toBe(
      ".q p, .q td > a:hover{ color: red; mso-line-height-rule: exactly }",
    );
    expect(scoped(':is(a, b) c, a[title="x, y"] {}')).toBe(
      '.q :is(a, b) c, .q a[title="x, y"]{}',
    );
    expect(scoped("*{margin:0}#outlook a{padding:0}")).toBe(
      ".q *{margin:0} .q #outlook a{padding:0}",
    );
  });

  it("takes the element for the page", () => {
    expect(
      scoped(
        "body{a:b} html{a:b} :root{--x:1} html body p{a:b} html > body.wide{a:b} body>table{a:b}",
      ),
    ).toBe(".q{a:b} .q{a:b} .q{--x:1} .q p{a:b} .q.wide{a:b} .q>table{a:b}");
    expect(scoped("body-text, .body, bodyx{a:b}")).toBe(
      ".q body-text, .q .body, .q bodyx{a:b}",
    );
  });

  it("goes into media queries and leaves animations and fonts alone", () => {
    expect(
      scoped(
        "@media (max-width: 600px) { p { a: b } @supports (a: b) { td { a: b } } }",
      ),
    ).toBe(
      "@media (max-width: 600px) {.q p{ a: b } @supports (a: b) {.q td{ a: b } } }",
    );
    const other =
      "@keyframes spin { from { a: b } to { a: c } } @font-face { font-family: X }";
    expect(scoped(other)).toBe(other.replace(/\} @font/, "} @font"));
    expect(
      scoped('@charset "utf-8"; @import "a.css"; @layer a, b; p{a:b}'),
    ).toBe("@layer a, b; .q p{a:b}");
  });

  it("reads old style sheets and drops broken rules, not their neighbours", () => {
    expect(scoped("<!-- /* Word */ p.MsoNormal {margin:0} -->")).toBe(
      ".q p.MsoNormal{margin:0}",
    );
    expect(scoped("} p{a:b} td{a:b}")).toBe(".q td{a:b}");
    expect(scoped("a,,b{a:b} i{a:b}")).toBe(".q i{a:b}");
    expect(scoped("p{a:b} td{a:b")).toBe(".q p{a:b} .q td{a:b}");
    expect(scoped("@media print { p{a:b")).toBe("@media print {.q p{a:b} }");
    expect(scoped("p")).toBe("");
  });

  it("can't be left through strings or escapes", () => {
    for (const css of [
      String.raw`a[title="}</style><p>"] { a: b }`,
      String.raw`p { content: "}" } \7d x { a: b }`,
      "p { a: '\n} x { a: b }",
    ]) {
      const out = scoped(css);
      expect(out, css).not.toContain("</style");
      for (const rule of out.split("}").slice(0, -1))
        if (rule.includes("{") && !rule.includes('"'))
          expect(rule.trim(), css).toMatch(/^\.q /);
    }
  });
});

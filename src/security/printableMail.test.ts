import { describe, expect, it } from "vitest";
import { buildPrintableMail } from "./printableMail";
import { sanitizeMailHtml } from "./sanitize";

const MAIL = `<html><head><style>
@import url("https://tracker.example/x.css");
@font-face { font-family: X; src: url(https://fonts.example/x.woff2); }
.banner { background: url(https://cdn.example/bg.png); color: red; }
</style></head><body bgcolor="#eee">
<p class="banner">Hello</p>
<img src="https://cdn.example/logo.png" srcset="https://cdn.example/logo@2x.png 2x" alt="Logo">
<img src="cid:part1@example" alt="Inline">
<div style="background-image: url('https://cdn.example/p.png')">Box</div>
<script>alert(1)</script>
</body></html>`;

/** The printable mail as HTML, as it ends up in the page's shadow root. */
const build = (allowRemoteContent: boolean, html = MAIL) => {
  const root = document.createElement("div");
  root.append(
    buildPrintableMail(sanitizeMailHtml(html).html, {
      allowRemoteContent,
      inlineImages: { "part1@example": "data:image/png;base64,AAAA" },
    }),
  );
  return root.innerHTML;
};

describe("buildPrintableMail", () => {
  it("leaves out remote images, style sheets and fonts, and resolves inline images", () => {
    const html = build(false);
    expect(html).not.toMatch(/https:\/\//);
    expect(html).not.toMatch(/@import|@font-face/);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain("color: red");
    expect(html).toContain("Hello");
    expect(html).not.toContain("<script");
  });

  it("keeps remote images where the reader would load them, never style sheets or fonts", () => {
    const html = build(true);
    expect(html).toContain('src="https://cdn.example/logo.png"');
    expect(html).toContain('url("https://cdn.example/bg.png")');
    expect(html).not.toMatch(/@import|@font-face/);
  });

  it("puts the mail's styles before its body, for a shadow root", () => {
    const html = build(false);
    expect(html.indexOf(".banner")).toBeLessThan(html.indexOf('part="mail"'));
    expect(html.startsWith("<style>")).toBe(true);
  });

  it.each([
    '<img src="/\t/t.example/p.gif">',
    '<img src="\\\\t.example/p.gif">',
    '<img src=" https:t.example/p.gif">',
    '<picture><source srcset="https://t.example/p.gif 1x"><img></picture>',
    '<video poster="https://t.example/p.gif"></video>',
    '<table background="//t.example/p.gif"></table>',
    '<p style="background:image-set(&quot;https://t.example/x&quot; 1x)">x</p>',
    '<p style="background:-webkit-image-set(url(https://t.example/x) 1x)">x</p>',
    '<p style="background:\\75rl(https://t.example/x)">x</p>',
    "<p style=\"list-style:u\\52 L( 'https://t.example/x' )\">x</p>",
    '<p style="--a:&quot;https://t.example/x&quot;;background:image-set(var(--a) 1x)">x</p>',
    "<style>.x{background:url(/**/https://t.example/x)}</style>",
    "<style>.x{content:'\\'';background:url(https://t.example/x)}</style>",
    '<svg><filter id="f"><feImage href="https://t.example/x"/></filter></svg>',
    '<svg><image xlink:href="https://t.example/x"/></svg>',
    '<svg><rect mask="url(https://t.example/m#m)"/></svg>',
    '<svg><rect mask="\\75 rl(https://t.example/m#m)"/></svg>',
  ])("lets nothing remote through: %s", (html) => {
    expect(build(false, html)).not.toContain("t.example");
  });

  it("keeps links, texts and what belongs to the mail", () => {
    const html = build(
      false,
      `<style>a[href="https://a.example/"] { color: red; }</style>
       <a href="https://a.example/">a</a> <img alt="https://b.example/">
       <svg><linearGradient id="g"/><rect fill="url(#g)"/></svg>
       <p style="background: url(data:image/png;base64,AAAA)">x</p>`,
    );
    expect(html).toContain('a[href="https://a.example/"] { color: red; }');
    expect(html).toContain('href="https://a.example/"');
    expect(html).toContain('alt="https://b.example/"');
    expect(html).toContain('fill="url(&quot;#g&quot;)"');
    expect(html).toContain("url(&quot;data:image/png;base64,AAAA&quot;)");
  });

  it("can't be made to build new elements out of a style sheet", () => {
    // Leaving out the @import must not put `</style><img …>` together.
    const html = build(
      false,
      "<style>a{}<@import 'x';/style><@import 'x';img src=x onerror=alert(1)></style>",
    );
    const parsed = new DOMParser().parseFromString(html, "text/html");
    expect(parsed.querySelector("img")).toBeNull();
  });
});

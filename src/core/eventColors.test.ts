import { describe, expect, it } from "vitest";
import widgets from "../../src-tauri/src/widgets.rs?raw";
import { OUTLOOK_CATEGORY_COLORS } from "../providers/microsoft/folders";
import { CSS_COLORS, cssColor, GOOGLE_COLORS } from "./eventColors";

describe("event colours", () => {
  it("are Google's eleven, on calendar servers under a CSS name of their own", () => {
    const ids = GOOGLE_COLORS.map(({ id }) => Number(id));
    expect(ids.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 11 }, (_, index) => index + 1),
    );
    expect(new Set(CSS_COLORS.map(({ id }) => id)).size).toBe(11);
    for (const { id, color } of CSS_COLORS) expect(cssColor(id)).toBe(color);
  });

  it("read other programs' colours, and nothing else", () => {
    expect(cssColor(" SteelBlue ")).toBe("#4682b4");
    expect(cssColor("#A1B2C3")).toBe("#a1b2c3");
    for (const wrong of ["", "red;background:url(x)", "constructor", 7, null])
      expect(cssColor(wrong)).toBeUndefined();
  });

  // Android's background check colours the Agenda widget without the app.
  it("are the same ones in the widgets' Rust code", () => {
    for (const { id, color } of GOOGLE_COLORS)
      expect(widgets).toContain(`"${id}" => "${String(color)}"`);
    const [, list = ""] =
      /const CATEGORY_COLORS[^=]*= \[([^\]]*)\]/.exec(widgets) ?? [];
    expect(list.match(/#[0-9a-f]{6}/g)).toEqual(
      OUTLOOK_CATEGORY_COLORS.map(({ background }) => background),
    );
  });
});

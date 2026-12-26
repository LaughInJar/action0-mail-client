import { isEmbedded, isRemote, type RemotePolicy } from "./remote";

/** Result of {@link filterCss}. */
export interface FilteredCss {
  /** The CSS without what the policy doesn't allow. */
  readonly css: string;
  /** True if it refers to something on another server (allowed or not). */
  readonly remote: boolean;
}

/**
 * A piece of CSS. Function and at-rule names are decoded and lower case;
 * `text` is what goes into the result.
 */
type Token =
  | { readonly type: "string" | "url"; readonly value: string }
  | {
      readonly type: "function" | "at";
      readonly name: string;
      readonly text: string;
    }
  | { readonly type: "open" | "close" | "other"; readonly text: string };

const CLOSERS: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
};

/** CSS without any of these can't refer to anything. */
const MAY_LOAD = /[(@"'\\]/;

/** Replaces a value that isn't allowed. */
const NONE = " none ";

/**
 * Removes from CSS (a style sheet, a `style` attribute, or an SVG
 * attribute like `mask`) what would load something the policy doesn't
 * allow: only embedded (`data:`) pictures stay, with
 * `policy.allowRemoteImages` also remote ones. `@import` and fonts from
 * elsewhere always go, as in the reader's frame.
 *
 * It reads the CSS the way browsers do (CSS Syntax Level 3) instead of
 * searching for known patterns, so escapes (`\75rl(…)`), comments and
 * strings (`image-set("…")`) can't hide an address. The result is written
 * anew from what was read: comments are emptied, and strings and addresses
 * are quoted and escaped, so a browser can't see anything else in it.
 */
export function filterCss(css: string, policy: RemotePolicy): FilteredCss {
  if (!MAY_LOAD.test(css)) return { css, remote: false };
  const tokens = tokenize(css);
  const filter = new Filter(tokens, policy);
  const filtered = filter.range(0, tokens.length, false);
  return { css: filtered, remote: filter.remote };
}

/** The height mails are laid out for, instead of the frame's (px). */
const VIEWPORT_HEIGHT = 600;

/** Lengths that follow the height of the window (`vmax` may, `vmin` can't grow with it). */
const HEIGHT_UNITS = /\d(?:[sld]?v[hb]|[sld]?vmax)\b/i;
const HEIGHT_LENGTH =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)([sld]?v(?:h|b|max))$/i;

/**
 * Gives lengths like `100vh` a fixed size. The reader's frame is as high
 * as the mail in it: a mail as high as its frame would make both grow
 * without end.
 */
export function fixViewportHeights(css: string): string {
  if (!HEIGHT_UNITS.test(css)) return css;
  return tokenize(css)
    .map((token) => {
      const [, amount, unit] =
        token.type === "other" ? (HEIGHT_LENGTH.exec(token.text) ?? []) : [];
      if (amount === undefined || unit === undefined) return cssText(token);
      return /max$/i.test(unit)
        ? `${amount}vw`
        : `${String((Number(amount) * VIEWPORT_HEIGHT) / 100)}px`;
    })
    .join("");
}

/** At-rules with rules of their own inside. */
const GROUPS = new Set(["media", "supports", "layer", "container"]);

/** At-rules that only make sense at the start of a style sheet of its own. */
const SHEET_RULES = new Set(["import", "charset", "namespace"]);

/** What stands between rules and means nothing. */
const BETWEEN_RULES = /^(?:\s*|\/\*\*\/|<!--|-->)$/;

/** The page itself at the start of a selector. */
const PAGE = /^(?:html|body|:root)(?![\w\u0080-\uffff\\-])/i;

/**
 * A style sheet whose rules only apply inside the element that `scope`
 * selects (".a0-q1"): `p` becomes `.a0-q1 p`, and `body`, `html` and
 * `:root` that element itself. For mail quoted in another one, whose
 * styles would otherwise change the text around it.
 */
export function scopeCss(css: string, scope: string): string {
  return scopeRules(tokenize(css), scope);
}

function scopeRules(tokens: readonly Token[], scope: string): string {
  let css = "";
  let i = 0;
  while (i < tokens.length) {
    const first = tokens[i];
    if (!first) break;
    if (first.type === "other" && BETWEEN_RULES.test(first.text)) {
      i++;
      continue;
    }
    const start = i;
    const isBlock = (token: Token | undefined) =>
      token?.type === "open" && token.text === "{";
    const isEnd = (token: Token | undefined) =>
      token?.type === "other" && token.text === ";";
    while (i < tokens.length && !isBlock(tokens[i])) {
      if (first.type === "at" && isEnd(tokens[i])) break;
      const token = tokens[i];
      i =
        token?.type === "function" || token?.type === "open"
          ? closing(tokens, i, tokens.length) + 1
          : i + 1;
    }
    const prelude = tokens.slice(start, i);
    if (!isBlock(tokens[i])) {
      // `@layer a, b;` (or the end of a sheet that was cut off).
      if (first.type === "at" && isEnd(tokens[i])) {
        if (!SHEET_RULES.has(first.name))
          css += `${prelude.map(cssText).join("")};\n`;
      }
      i++;
      continue;
    }
    const close = closing(tokens, i, tokens.length);
    const block = tokens.slice(i + 1, close);
    i = close + 1;
    if (first.type === "at") {
      const inside = GROUPS.has(first.name)
        ? scopeRules(block, scope)
        : block.map(cssText).join("");
      css += `${prelude.map(cssText).join("")}{${inside}}\n`;
    } else {
      const selectors = selectorsOf(prelude).map((selector) =>
        scopeSelector(selector, scope),
      );
      // Browsers skip the whole rule if one of its selectors is broken.
      if (selectors.includes(undefined)) continue;
      css += `${selectors.join(", ")}{${block.map(cssText).join("")}}\n`;
    }
  }
  return css;
}

/** The selectors of a rule, one by one. */
function selectorsOf(prelude: readonly Token[]): string[] {
  const selectors: string[] = [];
  let selector = "";
  let depth = 0;
  for (const token of prelude) {
    if (token.type === "function" || token.type === "open") depth++;
    if (token.type === "close") depth--;
    if (depth === 0 && token.type === "other" && token.text === ",") {
      selectors.push(selector);
      selector = "";
    } else if (!(token.type === "other" && token.text === "/**/"))
      selector += cssText(token);
  }
  return [...selectors, selector];
}

function scopeSelector(selector: string, scope: string): string | undefined {
  let rest = selector.trim();
  if (rest === "" || /[;{}]/.test(rest)) return undefined;
  let page = false;
  for (;;) {
    // `html body` and `html > body` are the one element, too.
    const next = page ? rest.replace(/^\s*(?:>\s*)?(?=body)/i, "") : rest;
    if (!PAGE.test(next)) break;
    rest = next.replace(PAGE, "");
    page = true;
  }
  return page ? `${scope}${rest}` : `${scope} ${rest}`;
}

class Filter {
  /** Something on another server was seen. */
  remote = false;
  /** How much was left out because the policy doesn't allow it. */
  #dropped = 0;
  readonly #tokens: readonly Token[];
  readonly #policy: RemotePolicy;

  constructor(tokens: readonly Token[], policy: RemotePolicy) {
    this.#tokens = tokens;
    this.#policy = policy;
  }

  /** The tokens from `start` to before `end`, filtered; `font`: inside `@font-face`. */
  range(start: number, end: number, font: boolean): string {
    let css = "";
    /** Closing brackets still to come, innermost last. */
    const open: string[] = [];
    for (let i = start; i < end; i++) {
      const token = this.#tokens[i];
      if (!token) break;
      switch (token.type) {
        case "url":
          css += this.#allowed(token.value, font)
            ? `url(${quoted(token.value)})`
            : NONE;
          break;
        case "string": {
          // An address in a selector (`a[href="https://…"]`) loads nothing.
          const selector = open.at(-1) === "]";
          const remote = !selector && isRemote(token.value);
          css +=
            remote && !this.#allowed(token.value, font)
              ? NONE
              : quoted(token.value);
          break;
        }
        case "function": {
          if (token.name === "url" || token.name === "src") {
            const close = this.#closing(i, end);
            css += this.#address(i, close, font);
            i = close;
          } else if (/[^\w-]/.test(token.name)) {
            // No such function; browsers disagree where such names start.
            this.#dropped++;
            css += NONE;
            i = this.#closing(i, end);
          } else {
            open.push(")");
            css += token.text;
          }
          break;
        }
        case "at": {
          if (token.name === "import") {
            const last = this.#importEnd(i, end);
            // Only to notice what it refers to.
            this.range(i + 1, last, true);
            css += " ";
            i = last;
          } else if (token.name === "font-face" && !font) {
            const last = this.#blockEnd(i, end);
            const before = this.#dropped;
            const rule = this.range(i + 1, last + 1, true);
            css += this.#dropped > before ? " " : token.text + rule;
            i = last;
          } else css += token.text;
          break;
        }
        case "open":
          open.push(CLOSERS[token.text] ?? "");
          css += token.text;
          break;
        case "close":
          if (open.at(-1) === token.text) open.pop();
          css += token.text;
          break;
        case "other":
          css += token.text;
      }
    }
    return css;
  }

  /** `url("…")` or `src("…")`: kept only if it's just an allowed address. */
  #address(start: number, close: number, font: boolean): string {
    const inside = this.#tokens
      .slice(start + 1, close)
      .filter((token) => token.type !== "other" || token.text.trim() !== "");
    const [address] = inside;
    let ok = address?.type === "string" && inside.length === 1;
    for (const token of inside)
      if (token.type === "string" || token.type === "url")
        ok = this.#allowed(token.value, font) && ok;
    if (ok && address?.type === "string")
      return `url(${quoted(address.value)})`;
    this.#dropped++;
    return NONE;
  }

  /** Whether the address may stay; notes remote ones. */
  #allowed(url: string, font: boolean): boolean {
    const remote = isRemote(url);
    if (remote) this.remote = true;
    const allowed =
      isEmbedded(url) || (remote && !font && this.#policy.allowRemoteImages);
    if (!allowed) this.#dropped++;
    return allowed;
  }

  #closing(start: number, end: number): number {
    return closing(this.#tokens, start, end);
  }

  /** The `;` that ends the `@import` at `start`, or what comes instead. */
  #importEnd(start: number, end: number): number {
    for (let i = start + 1; i < end; i++) {
      const token = this.#tokens[i];
      if (token?.type === "function") i = this.#closing(i, end);
      else if (token?.type === "other" && token.text === ";") return i;
      else if (token?.type === "open") {
        const close = this.#closing(i, end);
        if (token.text === "{") return close;
        i = close;
      } else if (token?.type === "close" && token.text === "}") return i - 1;
    }
    return end;
  }

  /** The end of the block of the at-rule at `start`. */
  #blockEnd(start: number, end: number): number {
    for (let i = start + 1; i < end; i++) {
      const token = this.#tokens[i];
      if (token?.type === "open" && token.text === "{")
        return Math.min(this.#closing(i, end), end - 1);
      if (token?.type === "other" && token.text === ";") return i;
    }
    return end - 1;
  }
}

/** The bracket that closes the one at `start` (`end` if none does). */
function closing(tokens: readonly Token[], start: number, end: number): number {
  const open: string[] = [];
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token?.type === "function") open.push(")");
    else if (token?.type === "open") open.push(CLOSERS[token.text] ?? "");
    else if (token?.type === "close" && open.at(-1) === token.text) {
      open.pop();
      if (open.length === 0) return i;
    }
  }
  return end;
}

/** A token as CSS again. */
function cssText(token: Token): string {
  switch (token.type) {
    case "string":
      return quoted(token.value);
    case "url":
      return `url(${quoted(token.value)})`;
    case "function":
    case "at":
    case "open":
    case "close":
    case "other":
      return token.text;
  }
}

/** `value` as a CSS string that also can't end a `<style>` element. */
function quoted(value: string): string {
  const escaped = value.replace(
    // eslint-disable-next-line no-control-regex -- exactly these need escapes
    /["\\<\u0000-\u001f\u007f]/g,
    (char) => `\\${char.charCodeAt(0).toString(16)} `,
  );
  return `"${escaped}"`;
}

const isNewline = (char: string) => char === "\n";
const isSpace = (char: string) => /^[\n\t ]$/.test(char);
const isDigit = (char: string) => /^[0-9]$/.test(char);
const isNameStart = (char: string) => /^[a-z_\u0080-\uffff]$/i.test(char);
const isName = (char: string) => /^[\w\u0080-\uffff-]$/.test(char);

/** CSS as the tokens browsers read in it (CSS Syntax Level 3, §4). */
function tokenize(source: string): Token[] {
  const css = source.replace(/\r\n?|\f/g, "\n").replaceAll("\0", "\ufffd");
  const tokens: Token[] = [];
  let i = 0;

  const at = (index: number) => css[index] ?? "";
  const isEscape = (index: number) =>
    at(index) === "\\" && !isNewline(at(index + 1));
  const startsName = (index: number): boolean =>
    at(index) === "-"
      ? isNameStart(at(index + 1)) ||
        at(index + 1) === "-" ||
        isEscape(index + 1)
      : isNameStart(at(index)) || isEscape(index);
  const startsNumber = (index: number): boolean => {
    const digits = /^[+-]$/.test(at(index)) ? index + 1 : index;
    return (
      isDigit(at(digits)) || (at(digits) === "." && isDigit(at(digits + 1)))
    );
  };

  /** The character an escape stands for; `i` is at the backslash. */
  const escape = (): string => {
    i++;
    const hex = /^[0-9a-f]{1,6}/i.exec(css.slice(i, i + 6))?.[0];
    if (hex) {
      i += hex.length;
      if (isSpace(at(i))) i++;
      const code = Number.parseInt(hex, 16);
      const bad = code === 0 || code > 0x10ffff || (code & 0xfff800) === 0xd800;
      return bad ? "\ufffd" : String.fromCodePoint(code);
    }
    if (i >= css.length) return "\ufffd";
    const char = String.fromCodePoint(css.codePointAt(i) ?? 0xfffd);
    i += char.length;
    return char;
  };
  const name = (): string => {
    let value = "";
    while (i < css.length) {
      if (isName(at(i))) value += at(i++);
      else if (isEscape(i)) value += escape();
      else break;
    }
    return value;
  };
  const string = (): string | undefined => {
    const quote = at(i++);
    let value = "";
    while (i < css.length) {
      const char = at(i);
      if (char === quote) {
        i++;
        break;
      }
      // Not a string after all; the line break stands for itself.
      if (isNewline(char)) return undefined;
      if (char === "\\") {
        if (isNewline(at(i + 1))) i += 2;
        else if (i + 1 >= css.length) i++;
        else value += escape();
      } else {
        value += char;
        i++;
      }
    }
    return value;
  };
  /** The rest of `url(…` without quotes; undefined if it's malformed. */
  const url = (): string | undefined => {
    while (isSpace(at(i))) i++;
    let value = "";
    while (i < css.length) {
      const char = at(i);
      if (char === ")") {
        i++;
        return value;
      }
      if (isSpace(char)) {
        while (isSpace(at(i))) i++;
        if (i >= css.length || at(i) === ")") continue;
        break;
      }
      // eslint-disable-next-line no-control-regex -- as the standard says
      if (/["'(\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(char)) break;
      if (isEscape(i)) value += escape();
      else if (char === "\\") break;
      else {
        value += char;
        i++;
      }
    }
    if (i >= css.length) return value;
    while (i < css.length && at(i) !== ")") {
      if (isEscape(i)) escape();
      else i++;
    }
    i++;
    return undefined;
  };

  while (i < css.length) {
    const char = at(i);
    const start = i;
    if (char === "/" && at(i + 1) === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 2;
      tokens.push({ type: "other", text: "/**/" });
    } else if (char === '"' || char === "'") {
      const value = string();
      if (value !== undefined) tokens.push({ type: "string", value });
    } else if (startsNumber(i)) {
      i +=
        /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/i.exec(
          css.slice(i, i + 64),
        )?.[0].length ?? 1;
      // Its unit (or more digits of a very long number, read as another one).
      if (startsName(i)) name();
      tokens.push({ type: "other", text: css.slice(start, i) });
    } else if (char === "#" && (isName(at(i + 1)) || isEscape(i + 1))) {
      i++;
      name();
      tokens.push({ type: "other", text: css.slice(start, i) });
    } else if (char === "@" && startsName(i + 1)) {
      i++;
      const value = name().toLowerCase();
      tokens.push({ type: "at", name: value, text: css.slice(start, i) });
    } else if (css.startsWith("-->", i) || css.startsWith("<!--", i)) {
      // What's left of hiding style sheets from ancient browsers.
      i += char === "-" ? 3 : 4;
      tokens.push({ type: "other", text: css.slice(start, i) });
    } else if (startsName(i)) {
      const value = name().toLowerCase();
      if (at(i) !== "(") {
        tokens.push({ type: "other", text: css.slice(start, i) });
        continue;
      }
      i++;
      const text = css.slice(start, i);
      let first = i;
      while (isSpace(at(first))) first++;
      if (value === "url" && !/^["']$/.test(at(first))) {
        const address = url();
        tokens.push(
          address === undefined
            ? { type: "other", text: NONE }
            : { type: "url", value: address },
        );
      } else tokens.push({ type: "function", name: value, text });
    } else {
      i++;
      tokens.push(
        char === "(" || char === "[" || char === "{"
          ? { type: "open", text: char }
          : char === ")" || char === "]" || char === "}"
            ? { type: "close", text: char }
            : { type: "other", text: char },
      );
    }
  }
  return tokens;
}

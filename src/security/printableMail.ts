import { filterAttribute } from "./attributes";
import { filterCss } from "./css";

/** Options of {@link buildPrintableMail}. */
export interface PrintableMailOptions {
  /** Allow remote images (https/http), as the reader does for this message. */
  readonly allowRemoteContent: boolean;
  /** `data:` URLs of inline images, keyed by content ID (`cid:` references). */
  readonly inlineImages?: Readonly<Record<string, string>>;
}

/** Styles of the printout around the mail: like the reader's frame, for paper. */
const PRINT_CSS = `
:host { display: block; color: #111827; font: 11pt/1.5 system-ui, sans-serif; overflow-wrap: break-word; }
img { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; }
table { max-width: 100%; }
a { color: inherit; }
`;

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * A sanitized mail (from `sanitizeMailHtml`) as the inside of a shadow
 * root for printing: its own styles (kept inside the shadow root) and its
 * body, inline images resolved.
 *
 * The app's page allows remote images where the reader's frame doesn't, so
 * what the reader's CSP blocks is left out here instead: only embedded
 * pictures stay, remote ones if they're allowed, never remote style sheets
 * and fonts. It comes as nodes rather than HTML, so nothing is parsed again
 * after sanitizing.
 */
export function buildPrintableMail(
  sanitizedHtml: string,
  options: PrintableMailOptions,
): DocumentFragment {
  // An inert document: nothing loads before the nodes are in the page.
  const doc = new DOMParser().parseFromString(sanitizedHtml, "text/html");
  const policy = { allowRemoteImages: options.allowRemoteContent };

  for (const image of doc.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    if (!/^cid:/i.test(src)) continue;
    const contentId = src.slice(4);
    const url =
      options.inlineImages?.[contentId] ??
      options.inlineImages?.[safeDecode(contentId)];
    if (url === undefined) image.removeAttribute("src");
    else image.setAttribute("src", url);
  }

  const styles: Element[] = [];
  for (const element of doc.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      const filtered = filterAttribute(element, name, value, policy).value;
      if (filtered === null) element.removeAttribute(name);
      else if (filtered !== value) element.setAttribute(name, filtered);
    }
    if (element.localName === "style") {
      element.textContent = filterCss(element.textContent, policy).css;
      styles.push(element);
    }
  }

  const base = doc.createElement("style");
  base.textContent = PRINT_CSS;
  const mail = doc.createElement("div");
  mail.setAttribute("part", "mail");
  // The mail's styles come first, wherever they were.
  const printable = doc.createDocumentFragment();
  printable.append(base, ...styles, mail);
  mail.append(...doc.body.childNodes);
  return printable;
}

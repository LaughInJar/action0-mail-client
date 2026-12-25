import DOMPurify, { type Config } from "dompurify";
import { filterAttribute, isLink } from "./attributes";
import { filterCss } from "./css";

/** Result of {@link sanitizeMailHtml}. */
export interface SanitizedMail {
  /** A complete, sanitized HTML document. */
  readonly html: string;
  /**
   * True if the mail references remote resources (images, CSS backgrounds,
   * imports). They stay blocked by the iframe's CSP until the user allows
   * them; this flag decides whether to offer that.
   */
  readonly hasRemoteContent: boolean;
}

/** Elements that could run code, submit data, navigate, or load other documents. */
const FORBIDDEN_TAGS = [
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "link",
  "meta",
  "base",
  "noscript",
];

const CONFIG: Config = {
  WHOLE_DOCUMENT: true,
  FORBID_TAGS: FORBIDDEN_TAGS,
  FORBID_ATTR: ["srcdoc", "formaction", "ping", "action"],
  ADD_ATTR: ["target"],
  ALLOW_DATA_ATTR: false,
};

/** For finding out what would be left out; nothing is changed here. */
const NOTHING_REMOTE = { allowRemoteImages: false } as const;

let purifier: ReturnType<typeof DOMPurify> | undefined;
/** Set by the hooks during one (synchronous) sanitize call. */
let remoteFound = false;

function getPurifier() {
  if (purifier) return purifier;
  const instance = DOMPurify(window);

  instance.addHook("uponSanitizeElement", (node, data) => {
    if (
      data.tagName === "style" &&
      filterCss(node.textContent ?? "", NOTHING_REMOTE).remote
    )
      remoteFound = true;
  });

  instance.addHook("afterSanitizeAttributes", (node) => {
    remoteFound ||= [...node.attributes].some(
      ({ name, value }) =>
        filterAttribute(node, name, value, NOTHING_REMOTE).remote,
    );
    // Also areas of image maps and links in SVG drawings: any of them would
    // otherwise open inside the mail's frame.
    if (
      isLink(node) &&
      (node.hasAttribute("href") || node.hasAttribute("xlink:href"))
    ) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });

  purifier = instance;
  return instance;
}

/**
 * Sanitizes the HTML body of a mail for display.
 *
 * This is the first of three layers: DOMPurify removes scripts, event
 * handlers, `javascript:` URLs, forms and embedded documents. The sandboxed
 * iframe (no `allow-scripts`) and its CSP (see `mailDocument.ts`) are the
 * other two.
 */
export function sanitizeMailHtml(html: string): SanitizedMail {
  const instance = getPurifier();
  remoteFound = false;
  try {
    const clean = instance.sanitize(html, {
      ...CONFIG,
      RETURN_TRUSTED_TYPE: false,
    });
    return { html: clean, hasRemoteContent: remoteFound };
  } finally {
    remoteFound = false;
  }
}

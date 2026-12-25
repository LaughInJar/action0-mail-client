import { filterCss } from "./css";
import { isEmbedded, isRemote, type RemotePolicy } from "./remote";

/** Attributes browsers load something from. */
const LOADING = new Set([
  "src",
  "srcset",
  "background",
  "poster",
  "data",
  "href",
  "xlink:href",
]);

/** Elements whose `src` isn't a picture; the reader's frame never loads those. */
const MEDIA = new Set(["video", "audio", "source", "track"]);

/** Links load nothing until they're clicked. */
export const isLink = (element: Element): boolean =>
  /^(?:a|area)$/i.test(element.localName);

/**
 * What the policy leaves of an attribute: its value, or `null` if it has
 * to go; and whether it would load something from another server.
 */
export function filterAttribute(
  element: Element,
  name: string,
  value: string,
  policy: RemotePolicy,
): { readonly value: string | null; readonly remote: boolean } {
  const { allowRemoteImages } = policy;
  if (LOADING.has(name)) {
    if (name.endsWith("href") && isLink(element))
      return { value, remote: false };
    if (name === "srcset") {
      const remote = value.split(/[\s,]+/).some(isRemote);
      return { value: allowRemoteImages ? value : null, remote };
    }
    const remote = isRemote(value);
    const media = name === "src" && MEDIA.has(element.localName);
    const allowed =
      isEmbedded(value) || (remote && allowRemoteImages && !media);
    return { value: allowed ? value : null, remote };
  }
  // SVG's attributes are CSS too: `mask="url(…)"`.
  if (name === "style" || (inSvg(element) && value.includes("("))) {
    const { css, remote } = filterCss(value, policy);
    return { value: css, remote };
  }
  // No other attribute should load anything. Addresses go anyway, except
  // from what is only text.
  const text = name === "alt" || name.startsWith("xmlns");
  const drop = !text && !allowRemoteImages && isRemote(value);
  return { value: drop ? null : value, remote: false };
}

const inSvg = (element: Element) =>
  element.namespaceURI === "http://www.w3.org/2000/svg";

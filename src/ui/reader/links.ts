import { isLink } from "../../security/attributes";

/**
 * A click in a mail's frame: if it's on a link the platform handles (the
 * desktop app opens web addresses in the browser and `mailto:` in a new
 * mail), the click does nothing else.
 */
export function followLinkClick(
  event: MouseEvent,
  followLink: (href: string) => boolean,
): void {
  const href = linkAt(event.target);
  if (href !== undefined && followLink(href)) event.preventDefault();
}

/** Where the link around `target` leads: `<a>`, an image map's `<area>`, or a link in an SVG drawing. */
function linkAt(target: EventTarget | null): string | undefined {
  // The frame's elements aren't `instanceof` this window's Element.
  let element = target && "closest" in target ? (target as Element) : null;
  for (; element; element = element.parentElement) {
    if (!isLink(element)) continue;
    const href =
      element.getAttribute("href") ?? element.getAttribute("xlink:href");
    if (href === null) continue;
    try {
      return new URL(href, element.baseURI).href;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

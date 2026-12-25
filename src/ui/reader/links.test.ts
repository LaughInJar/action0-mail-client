import { describe, expect, it, vi } from "vitest";
import { followLinkClick } from "./links";

describe("clicks on links in mail", () => {
  it("go to the platform, and do nothing else if it took them", () => {
    document.body.innerHTML =
      '<p><a href="https://example.org/news"><b>News</b></a> <span>text</span></p>';
    const followLink = vi.fn(() => true);
    const click = (selector: string) => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      document.querySelector(selector)?.dispatchEvent(event);
      return event;
    };
    document.addEventListener("click", (event) => {
      followLinkClick(event, followLink);
    });

    // A click inside the link counts as one on the link.
    expect(click("b").defaultPrevented).toBe(true);
    expect(followLink).toHaveBeenCalledWith("https://example.org/news");
    expect(click("span").defaultPrevented).toBe(false);

    followLink.mockReturnValue(false);
    expect(click("a").defaultPrevented).toBe(false);
  });

  it("count on image maps and in SVG drawings too", () => {
    document.body.innerHTML = `
      <map name="m"><area href="https://example.org/map"></map>
      <svg><a href="https://example.org/svg"><text>svg</text></a></svg>
      <svg><a xlink:href="https://example.org/old"><rect /></a></svg>
      <svg><a><circle /></a></svg>`;
    const followed: string[] = [];
    const listen = (event: MouseEvent) => {
      followLinkClick(event, (href) => {
        followed.push(href);
        return true;
      });
    };
    document.addEventListener("click", listen);
    for (const selector of ["area", "text", "rect", "circle"])
      document
        .querySelector(selector)
        ?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
    document.removeEventListener("click", listen);
    expect(followed).toEqual([
      "https://example.org/map",
      "https://example.org/svg",
      "https://example.org/old",
    ]);
  });
});

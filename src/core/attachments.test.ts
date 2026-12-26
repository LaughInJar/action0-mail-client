import { describe, expect, it } from "vitest";
import {
  fileAttachments,
  inlineImages,
  shownContentIds,
  showsPart,
} from "./attachments";
import { asAttachmentId } from "./ids";

const part = (id: string, contentId?: string, mimeType = "image/png") => ({
  id: asAttachmentId(id),
  filename: `${id}.png`,
  mimeType,
  size: 1,
  ...(contentId === undefined ? {} : { contentId }),
});

const ids = (parts: readonly { id: string }[]) => parts.map(({ id }) => id);

describe("fileAttachments", () => {
  const html = `<p>Hi</p><img src="cid:logo@x"><td background='CID:bg%40x'></td>
    <div style="background: url(cid:paper@x)"></div>`;

  it("are everything that isn't a picture in the text", () => {
    const message = {
      body: { html },
      attachments: [
        part("logo", "logo@x"),
        part("background", "bg@x"),
        part("paper", "paper@x"),
        // Apple Mail and Gmail give every file a Content-ID.
        part("invoice", "F00D-1@x", "application/pdf"),
        part("photo", "F00D-2@x"),
        part("plain"),
        // A PDF isn't shown even if an <img> asks for it.
        part("pdf", "logo@x", "application/pdf"),
      ],
    };
    expect(ids(inlineImages(message))).toEqual(["logo", "background", "paper"]);
    expect(ids(fileAttachments(message))).toEqual([
      "invoice",
      "photo",
      "plain",
      "pdf",
    ]);
  });

  it("are all parts of a mail without HTML", () => {
    const message = {
      body: { text: "See cid:logo@x" },
      attachments: [part("logo", "logo@x")],
    };
    expect(inlineImages(message)).toEqual([]);
    expect(ids(fileAttachments(message))).toEqual(["logo"]);
  });
});

describe("showsPart", () => {
  it("compares whole IDs, encoded or not", () => {
    expect(showsPart('<img src="cid:image1">', "image1")).toBe(true);
    expect(showsPart('<img src="cid:image10">', "image1")).toBe(false);
    expect(showsPart('<img src="cid:a%20b">', "a b")).toBe(true);
    expect(showsPart('<img src="cid:a b">', "a b")).toBe(true);
    expect(showsPart('<img src="cid:a&amp;b">', "a&b")).toBe(true);
    // Broken encoding is taken as it's written.
    expect(showsPart('<img src="cid:50%x">', "50%x")).toBe(true);
  });

  it("finds every address in the HTML", () => {
    expect([...shownContentIds('<img src="cid:a"><img src=cid:b>')]).toEqual([
      "a",
      "b",
    ]);
    expect(shownContentIds("<p>decid:e</p>").size).toBe(0);
  });
});

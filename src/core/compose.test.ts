// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  defaultSender,
  draftAttachments,
  forwardSubject,
  replyFrom,
  replyRecipients,
  replySubject,
  threadingFor,
} from "./compose";
import { asAttachmentId, asMessageId, asThreadId } from "./ids";
import type { EmailAddress, Message, Sender } from "./model";

const ME = "me@example.com";
const anna: EmailAddress = { name: "Anna", address: "anna@example.org" };
const bob: EmailAddress = { address: "bob@example.net" };
const carol: EmailAddress = { name: "Carol", address: "carol@example.com" };
const me: EmailAddress = { name: "Me", address: "ME@example.com" };

function original(extra: Partial<Message> = {}): Message {
  return {
    id: asMessageId("m1"),
    threadId: asThreadId("t1"),
    mailboxIds: [],
    from: anna,
    to: [me, bob],
    cc: [carol],
    bcc: [],
    replyTo: [],
    internetMessageId: "<m1@example.org>",
    references: ["<m0@example.org>"],
    subject: "Plans",
    snippet: "",
    receivedAt: "2026-10-18T10:00:00Z",
    flags: { seen: true, flagged: false },
    hasAttachments: false,
    body: { text: "Hi" },
    attachments: [],
    ...extra,
  };
}

describe("replyRecipients", () => {
  it("replies to the sender, or to Reply-To when set", () => {
    expect(replyRecipients(original(), "reply", [ME])).toEqual({
      to: [anna],
      cc: [],
    });
    const list: EmailAddress = { address: "list@example.org" };
    expect(
      replyRecipients(original({ replyTo: [list] }), "reply", [ME]).to,
    ).toEqual([list]);
  });

  it("reply all adds To and Cc without me and without duplicates", () => {
    expect(
      replyRecipients(original({ cc: [carol, anna, me] }), "reply-all", [ME]),
    ).toEqual({ to: [anna, bob], cc: [carol] });
  });

  it("goes back to the original recipients when replying to my own mail", () => {
    const sent = original({ from: me, to: [bob], cc: [carol] });
    expect(replyRecipients(sent, "reply", [ME])).toEqual({
      to: [bob],
      cc: [],
    });
    expect(replyRecipients(sent, "reply-all", [ME])).toEqual({
      to: [bob],
      cc: [carol],
    });
    // A note to self stays a note to self.
    expect(
      replyRecipients(original({ from: me, to: [me], cc: [] }), "reply", [ME])
        .to,
    ).toEqual([me]);
  });
});

describe("subjects", () => {
  it("adds Re: and Fwd: once", () => {
    expect(replySubject("Plans")).toBe("Re: Plans");
    expect(replySubject("RE: Plans")).toBe("RE: Plans");
    expect(replySubject("AW: Pläne")).toBe("AW: Pläne");
    expect(replySubject("")).toBe("Re:");
    expect(forwardSubject("Plans")).toBe("Fwd: Plans");
    expect(forwardSubject("Fw: Plans")).toBe("Fw: Plans");
    expect(forwardSubject("WG: Pläne")).toBe("WG: Pläne");
    expect(forwardSubject("Re: Plans")).toBe("Fwd: Re: Plans");
  });
});

describe("threadingFor", () => {
  it("references the conversation and replies to the message", () => {
    expect(threadingFor(original())).toEqual({
      threadId: "t1",
      inReplyTo: "<m1@example.org>",
      references: ["<m0@example.org>", "<m1@example.org>"],
    });
    const { internetMessageId, ...withoutId } = original();
    expect(threadingFor(withoutId)).toEqual({
      threadId: "t1",
      references: ["<m0@example.org>"],
    });
  });
});

describe("replyFrom", () => {
  const senders: Sender[] = [
    { address: "other@example.com", isDefault: false, signature: "" },
    { address: "me@example.com", isDefault: true, signature: "" },
    { address: "team@example.com", isDefault: false, signature: "" },
  ];

  it("answers from the address the mail was sent to", () => {
    expect(replyFrom(original(), senders)?.address).toBe("me@example.com");
    expect(
      replyFrom(
        original({ to: [bob], cc: [{ address: "Team@Example.com" }] }),
        senders,
      )?.address,
    ).toBe("team@example.com");
  });

  it("falls back to the default address", () => {
    expect(replyFrom(original({ to: [bob], cc: [] }), senders)?.address).toBe(
      "me@example.com",
    );
    expect(defaultSender([])).toBeUndefined();
  });

  const named: Sender[] = [
    { address: "me@example.com", name: "Me", isDefault: true, signature: "M" },
    { address: "shop@example.org", isDefault: false, signature: "S" },
  ];

  it("offers a +tag of one of your addresses, not set up, with that address's signature", () => {
    const tagged = original({
      to: [bob, { address: "Shop+Orders@example.org" }],
      cc: [],
    });
    expect(replyFrom(tagged, named, { catchAll: [] })).toEqual({
      address: "Shop+Orders@example.org",
      name: "Me",
      isDefault: false,
      signature: "S",
      setUp: false,
    });
    // Only for accounts whose addresses are managed in action0.
    expect(replyFrom(tagged, named)?.address).toBe("me@example.com");
  });

  it("offers any address at a catch-all domain, but only an opted-in one", () => {
    const toInfo = original({
      to: [{ address: "info@Family.example" }],
      cc: [],
    });
    expect(
      replyFrom(toInfo, named, { catchAll: ["family.example"] }),
    ).toMatchObject({
      address: "info@Family.example",
      name: "Me",
      signature: "M",
      setUp: false,
    });
    expect(replyFrom(toInfo, named, { catchAll: [] })?.address).toBe(
      "me@example.com",
    );
    // A set-up address the mail also went to comes first.
    expect(
      replyFrom(
        original({ to: [{ address: "info@family.example" }, me], cc: [] }),
        named,
        { catchAll: ["family.example"] },
      )?.address,
    ).toBe("me@example.com");
  });
});

describe("a message's parts in a draft made from it", () => {
  const part = (id: string, contentId?: string) => ({
    id: asAttachmentId(id),
    filename: `${id}.png`,
    mimeType: "image/png",
    size: 3,
    ...(contentId === undefined ? {} : { contentId }),
  });

  it("are inline only if the text shows them; a Content-ID alone means nothing", () => {
    const parts = draftAttachments({
      id: asMessageId("m1"),
      body: {
        html: '<img src="cid:logo@x"><img src="cid:a%2Bb%40x">',
      },
      attachments: [
        part("logo", "logo@x"),
        part("encoded", "a+b@x"),
        part("offer", "f_abc"),
        part("plain"),
      ],
    });
    expect(parts.map((p) => [p.filename, p.contentId])).toEqual([
      ["logo.png", "logo@x"],
      ["encoded.png", "a+b@x"],
      ["offer.png", undefined],
      ["plain.png", undefined],
    ]);
    expect(parts[2]?.source).toEqual({
      messageId: "m1",
      attachmentId: "offer",
    });
  });

  it("are files in a mail without HTML", () => {
    const [file] = draftAttachments({
      id: asMessageId("m1"),
      body: { text: "cid:f_abc" },
      attachments: [part("offer", "f_abc")],
    });
    expect(file).not.toHaveProperty("contentId");
  });
});

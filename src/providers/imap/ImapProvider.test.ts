// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { MailServerError } from "../../accounts/mailServer";
import { isMailError } from "../../core/errors";
import { asDraftId, asMailboxId, asMessageId } from "../../core/ids";
import { MemoryStorage } from "../../test/memoryStorage";
import { fakeImapBridge, imapMessage } from "../../test/imapBridge";
import { SenderStore } from "../senderStore";
import { ImapProvider } from "./ImapProvider";
import { toMailError, toSummary } from "./mappers";

const me = "me@example.com";

function provider(
  options: Parameters<typeof fakeImapBridge>[0] = {},
  extra: Partial<ConstructorParameters<typeof ImapProvider>[0]> = {},
) {
  const fake = fakeImapBridge(options);
  const settings = new MemoryStorage();
  const onAuthFailed = vi.fn();
  const imap = new ImapProvider({
    bridge: fake.bridge,
    key: `imap:${me}`,
    address: me,
    name: "Me",
    service: "imap.example.com",
    senders: new SenderStore(settings, `imap:${me}`),
    onAuthFailed,
    ...extra,
  });
  return { ...fake, imap, settings, onAuthFailed };
}

const draft = {
  to: [{ name: "Anna", address: "anna@example.org" }],
  cc: [],
  bcc: [{ address: "secret@example.net" }],
  subject: "Plans",
  html: "<p>Hi</p>",
  text: "Hi",
  attachments: [],
};

describe("ImapProvider", () => {
  it("is a folder account whose size limit leaves room for encoding", () => {
    const { imap } = provider({}, { maxBytes: 10 * 1024 * 1024 });
    expect(imap.capabilities).toMatchObject({
      mailboxKinds: ["folder", "view"],
      labels: false,
      threads: true,
      rawSource: true,
      signatureStore: "browser",
    });
    expect(imap.capabilities.maxAttachmentBytes).toBe(
      Math.floor((10 * 1024 * 1024) / 1.37),
    );
  });

  it("archives into Archive, creating it first if the account has none", async () => {
    const { imap, store, folders } = provider({
      messages: [imapMessage("m1", "f:INBOX")],
    });
    await imap.archive([asMessageId("m1")]);
    const archive = folders.find((folder) => folder.role === "archive");
    expect(archive?.name).toBe("Archive");
    expect(store.get("m1")?.message.mailboxIds).toEqual([archive?.id]);
    await imap.unarchive([asMessageId("m1")]);
    expect(store.get("m1")?.message.mailboxIds).toEqual(["f:INBOX"]);
  });

  it("puts mail into Trash and Junk, and back into the Inbox", async () => {
    const { imap, store } = provider({
      messages: [imapMessage("m1", "f:INBOX")],
    });
    await imap.trash([asMessageId("m1")]);
    expect(store.get("m1")?.message.mailboxIds).toEqual(["f:Trash"]);
    await imap.untrash([asMessageId("m1")]);
    await imap.reportSpam([asMessageId("m1")]);
    expect(store.get("m1")?.message.mailboxIds).toEqual(["f:Junk"]);
    await imap.notSpam([asMessageId("m1")]);
    expect(store.get("m1")?.message.mailboxIds).toEqual(["f:INBOX"]);
  });

  it("snoozes into a Snoozed folder with its time as a keyword, and brings it back unread", async () => {
    const { imap, store, folders } = provider({
      messages: [
        imapMessage("m1", "f:INBOX", {
          flags: { seen: true, flagged: false },
        }),
      ],
    });
    expect(imap.capabilities.snooze).toBe(true);
    await imap.snooze([asMessageId("m1")], new Date("2026-11-03T07:00:00Z"));
    const snoozed = folders.find((folder) => folder.role === "snoozed");
    expect(snoozed?.name).toBe("Snoozed (action0)");
    expect(store.get("m1")?.message).toMatchObject({
      mailboxIds: [snoozed?.id],
      snoozedUntil: "2026-11-03T07:00:00.000Z",
    });
    // A new time replaces the old one.
    await imap.snooze([asMessageId("m1")], new Date("2026-11-04T07:00:00Z"));
    expect(store.get("m1")?.keywords).toEqual(
      new Set(["$A0Snooze-20261104T0700Z"]),
    );
    const mailboxes = await imap.listMailboxes();
    expect(mailboxes.find((m) => m.role === "snoozed")?.kind).toBe("folder");

    await imap.unsnooze([asMessageId("m1")], { to: null, back: true });
    expect(store.get("m1")?.message).toMatchObject({
      mailboxIds: ["f:INBOX"],
      flags: { seen: false },
      backFromSnooze: true,
    });
    expect(store.get("m1")?.message.snoozedUntil).toBeUndefined();
    await imap.clearBackFromSnooze([asMessageId("m1")]);
    expect(store.get("m1")?.keywords).toEqual(new Set());
  });

  it("has mail that got stuck on its way back listed as such", async () => {
    const { imap, store, folders, bridge } = provider({
      messages: [imapMessage("m1", "f:INBOX")],
    });
    const id = asMessageId("m1");
    await imap.snooze([id], new Date("2026-11-03T07:00:00Z"));
    const snoozed = folders.find((folder) => folder.role === "snoozed");
    const call = bridge.call;
    const failMove = () =>
      vi
        .spyOn(bridge, "call")
        .mockImplementation((key, name, args, signal) =>
          name === "move"
            ? Promise.reject(new MailServerError("unreachable", "Gone"))
            : call(key, name, args, signal),
        );
    const failing = failMove();
    await expect(
      imap.unsnooze([id], { to: null, back: true }),
    ).rejects.toThrow();
    expect(store.get("m1")?.keywords).toEqual(new Set(["$A0Back"]));
    const listed = await imap.listMessages({
      mailboxId: asMailboxId(snoozed?.id ?? ""),
      limit: 10,
    });
    expect(listed.items).toMatchObject([{ id: "m1", backFromSnooze: true }]);

    // Taken out by the user: only the mark while it's on its way.
    failing.mockRestore();
    await imap.unsnooze([id], { to: null, back: false });
    expect(store.get("m1")?.message.mailboxIds).toEqual(["f:INBOX"]);
    expect(store.get("m1")?.keywords).toEqual(new Set());
  });

  it("says that a mail may be out when the server's answer got lost", () => {
    expect(
      toMailError(new MailServerError("unconfirmed", "The connection broke"), {
        service: "example.org",
      }),
    ).toMatchObject({ code: "network", reason: "sendUnconfirmed" });
  });

  it("empties only Trash and Junk", async () => {
    const { imap } = provider({
      messages: [imapMessage("m1", "f:Trash"), imapMessage("m2", "f:INBOX")],
    });
    const old = await imap.createMailbox({
      name: "Old",
      parentId: asMailboxId("f:Trash"),
    });
    expect(await imap.emptyMailbox(asMailboxId("f:Trash"))).toEqual({
      deleted: 1,
      folders: 1,
    });
    expect((await imap.listMailboxes()).map((m) => m.id)).not.toContain(old.id);
    await expect(imap.emptyMailbox(asMailboxId("f:INBOX"))).rejects.toThrow(
      /Only Trash and Junk/,
    );
  });

  it("says when a message is gone, but not when discarding a draft that is", async () => {
    const { imap } = provider({ messages: [] });
    await expect(imap.trash([asMessageId("m1")])).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(imap.deleteDraft(asDraftId("d1"))).resolves.toBeUndefined();
  });

  it("tells how many messages of each folder a view has", async () => {
    const { imap, bridge } = provider();
    vi.spyOn(bridge, "call").mockResolvedValueOnce({
      items: [],
      perFolder: 2000,
    });
    expect(
      await imap.listMessages({ mailboxId: asMailboxId("v:all"), limit: 5 }),
    ).toEqual({ items: [], perFolder: 2000 });
  });

  it("saves drafts in Drafts, replacing the version before", async () => {
    const { imap, store, appended } = provider();
    const first = await imap.saveDraft(draft);
    expect(appended[0]).toMatchObject({
      mailboxId: "f:Drafts",
      flags: ["\\Draft", "\\Seen"],
    });
    expect(appended[0]?.raw).toContain("Subject: Plans");
    expect(appended[0]?.raw).toContain("From: Me <me@example.com>");
    expect(appended[0]?.raw).toMatch(/Message-ID: <[0-9a-f]+@example\.com>/);
    const second = await imap.saveDraft({ ...draft, id: first.id });
    expect(store.has(first.messageId)).toBe(false);
    expect(store.has(second.messageId)).toBe(true);
    expect(await imap.draftIdOf(second.messageId)).toBe(second.id);
  });

  it("sends over SMTP without Bcc, keeps a copy with it in Sent, and deletes the draft", async () => {
    const { imap, sent, appended, store } = provider();
    const { id } = await imap.saveDraft(draft);
    const result = await imap.sendDraft({ ...draft, id });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.envelope).toEqual({
      from: me,
      to: ["anna@example.org", "secret@example.net"],
    });
    expect(sent[0]?.raw).not.toContain("secret@example.net");
    const copy = appended.find((entry) => entry.mailboxId === "f:Sent");
    expect(copy?.flags).toEqual(["\\Seen"]);
    expect(copy?.raw).toContain("Bcc: secret@example.net");
    // The same Message-ID went out and was kept.
    const messageId = /Message-ID: (.*)/.exec(sent[0]?.raw ?? "")?.[1];
    expect(copy?.raw).toContain(`Message-ID: ${messageId ?? "?"}`);
    expect(store.has(id)).toBe(false);
    expect(store.get(result.messageId)?.message.mailboxIds).toEqual(["f:Sent"]);
  });

  it("keeps a scheduled draft's time in its header, never in what's sent", async () => {
    const { imap, sent, appended } = provider();
    expect(imap.capabilities.scheduling).toBe("drafts");
    const schedule = { sendAt: new Date("2026-11-03T07:00:00Z"), by: "dev1" };
    const { id } = await imap.saveDraft(draft);
    const { messageId } = await imap.scheduleDraft({ ...draft, id }, schedule);
    expect(appended.at(-1)?.raw).toContain(
      "X-Action0-Send-At: 2026-11-03T07:00:00.000Z; by=dev1",
    );
    await imap.sendDraft({ ...draft, id: asDraftId(messageId), schedule });
    expect(sent[0]?.raw).not.toContain("X-Action0-Send-At");
    expect(appended.at(-1)?.raw).not.toContain("X-Action0-Send-At");
  });

  it("reads the marker of a scheduled draft's row", () => {
    expect(
      toSummary({
        ...imapMessage("m1", "f:Drafts"),
        sendAt: "2026-11-03T07:00:00.000Z; by=dev1",
      }),
    ).toMatchObject({
      sendAt: "2026-11-03T07:00:00.000Z",
      scheduledBy: "dev1",
    });
  });

  describe("when the copy in Sent fails after sending", () => {
    /** The server takes no new mail into Sent (over quota), and maybe no moves. */
    function overQuota({ moves }: { moves: boolean }) {
      const setup = provider();
      const { append, call } = setup.bridge;
      const quota = new MailServerError("server", "Quota exceeded");
      vi.spyOn(setup.bridge, "append").mockImplementation(
        (key, request, raw) =>
          request.mailboxId === "f:Sent"
            ? Promise.reject(quota)
            : append(key, request, raw),
      );
      vi.spyOn(setup.bridge, "call").mockImplementation((key, name, request) =>
        name === "move" && !moves
          ? Promise.reject(quota)
          : call(key, name, request),
      );
      return setup;
    }

    it("makes the draft the copy", async () => {
      const { imap, sent, store } = overQuota({ moves: true });
      const { id } = await imap.saveDraft(draft);
      const result = await imap.sendDraft({ ...draft, id });
      expect(result).toEqual({ messageId: id });
      expect(sent).toHaveLength(1);
      expect(store.get(id)?.message).toMatchObject({
        mailboxIds: ["f:Sent"],
        draft: false,
        flags: { seen: true },
      });
    });

    it("says so if that fails too, but never that the mail wasn't sent", async () => {
      const { imap, sent, store } = overQuota({ moves: false });
      const { id } = await imap.saveDraft(draft);
      const result = await imap.sendDraft({ ...draft, id });
      expect(result.copyFailed).toMatchObject({ message: "Quota exceeded" });
      expect(sent).toHaveLength(1);
      expect(store.get(id)?.message.mailboxIds).toEqual(["f:Drafts"]);
    });

    it("doesn't matter for calendar mail", async () => {
      const { imap, sent } = overQuota({ moves: false });
      await imap.sendCalendarMail({
        from: { address: me },
        to: [{ address: "anna@example.org" }],
        subject: "Accepted: Lunch",
        text: "Yes",
        html: "<p>Yes</p>",
        attachments: [],
      } as never);
      expect(sent).toHaveLength(1);
    });
  });

  it("doesn't add a Sent copy when the server keeps one itself", async () => {
    const { imap, appended } = provider({}, { savesSent: true });
    const { id } = await imap.saveDraft(draft);
    await imap.sendDraft({ ...draft, id });
    expect(appended.filter((entry) => entry.mailboxId === "f:Sent")).toEqual(
      [],
    );
  });

  it("reads a draft back for editing", async () => {
    const { imap } = provider({
      messages: [
        imapMessage("d1", "f:Drafts", {
          draft: true,
          body: { text: "Line one\nLine two" },
          inReplyTo: "<a@x>",
          references: ["<z@x>", "<a@x>"],
          attachments: [
            {
              id: "2",
              filename: "plan.pdf",
              mimeType: "application/pdf",
              size: 10,
              // As Gmail and others mark every file.
              contentId: "f_abc",
            },
          ],
        }),
      ],
    });
    const saved = await imap.getDraft(asDraftId("d1"));
    expect(saved.html).toBe("<div>Line one<br>Line two</div>");
    expect(saved.threading).toMatchObject({
      inReplyTo: "<a@x>",
      references: ["<z@x>", "<a@x>"],
    });
    expect(saved.attachments[0]).toMatchObject({
      filename: "plan.pdf",
      source: { messageId: "d1", attachmentId: "2" },
    });
    // Not an inline image nobody sees: it stays a file when it's sent.
    expect(saved.attachments[0]).not.toHaveProperty("contentId");
  });

  it("keeps signatures in the app and sends from the account's address", async () => {
    const { imap } = provider();
    await imap.updateSignature(me, "<p>Me</p>");
    expect(await imap.listSenders()).toEqual([
      { address: me, name: "Me", isDefault: true, signature: "<p>Me</p>" },
    ]);
  });

  it("sends from an added address with its Reply-To, as the SMTP sender too", async () => {
    const { imap, sent } = provider();
    await imap.saveSenders(
      [{ address: "shop@example.com", name: "Shop", isDefault: false }],
      ["example.com"],
    );
    expect((await imap.listSenders()).map((s) => s.address)).toEqual([
      me,
      "shop@example.com",
    ]);
    expect(await imap.catchAllDomains()).toEqual(["example.com"]);
    const alias = {
      ...draft,
      from: { name: "Shop", address: "info@example.com" },
      replyTo: [{ address: "desk@example.com" }],
    };
    const { id } = await imap.saveDraft(alias);
    expect((await imap.getDraft(id)).replyTo).toEqual([
      { address: "desk@example.com" },
    ]);
    await imap.sendDraft({ ...alias, id });
    expect(sent[0]?.envelope.from).toBe("info@example.com");
    expect(sent[0]?.raw).toContain("From: Shop <info@example.com>");
    expect(sent[0]?.raw).toContain("Reply-To: desk@example.com");
  });

  it("turns a refused login into auth-required and says so", async () => {
    const { imap, bridge, onAuthFailed } = provider();
    vi.spyOn(bridge, "call").mockRejectedValue(
      new MailServerError("auth", "AUTHENTICATIONFAILED"),
    );
    const error: unknown = await imap.listMailboxes().catch((e: unknown) => e);
    expect(isMailError(error, "auth-required")).toBe(true);
    expect(onAuthFailed).toHaveBeenCalled();
  });

  it("names an existing folder when creating one fails", async () => {
    const { imap } = provider();
    const error: unknown = await imap
      .createMailbox({ name: "Trash" })
      .catch((e: unknown) => e);
    expect(isMailError(error)).toBe(true);
    expect(isMailError(error) && error.params).toEqual({ name: "Trash" });
  });
});

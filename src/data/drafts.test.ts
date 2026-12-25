import { describe, expect, it, vi } from "vitest";
import { AccountRegistry } from "../accounts/AccountRegistry";
import type { ComposerContent } from "../compose/session";
import { MailError } from "../core/errors";
import { createDemoData, DEMO_MAILBOX } from "../providers/fake/demoData";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import {
  createDemoModule,
  DEMO_ACCOUNT,
  DEMO_WORK_ACCOUNT,
} from "../providers/fake/module";
import { createDraftSync } from "./drafts";
import { createQueryClient } from "./queryClient";

const subjectsOf = async (
  provider: FakeMailProvider,
  role: "drafts" | "scheduled",
) => {
  const mailbox = (await provider.listMailboxes()).find((m) => m.role === role);
  if (!mailbox) return [];
  const { items } = await provider.listMessages({
    mailboxId: mailbox.id,
    limit: 50,
  });
  return items.map((item) => [item.subject, item.sendAt]);
};

async function setup() {
  const data = createDemoData(Date.parse("2026-10-18T12:00:00Z"));
  const registry = new AccountRegistry({
    modules: [createDemoModule({ latencyMs: 5, data: () => data })],
    storage: undefined,
  });
  await registry.add("demo");
  const provider = registry.get(DEMO_ACCOUNT.id)?.provider as FakeMailProvider;
  const sync = createDraftSync(createQueryClient(), registry);
  const subjects = async (mailboxId: typeof DEMO_MAILBOX.drafts) =>
    (await provider.listMessages({ mailboxId, limit: 50 })).items.map(
      (m) => m.subject,
    );
  return { sync, subjects, provider };
}

const content = (subject: string): ComposerContent => ({
  to: [{ address: "anna@example.org" }],
  cc: [],
  bcc: [],
  subject,
  body: "<p>Hi</p>",
  attachments: [],
});

describe("DraftSync", () => {
  it("never makes two drafts for one composer, even when saves overlap", async () => {
    const { sync, subjects } = await setup();
    const first = sync.save(1, DEMO_ACCOUNT.id, content("One"), undefined);
    const second = sync.save(1, DEMO_ACCOUNT.id, content("Two"), undefined);
    const [a, b] = await Promise.all([first, second]);
    expect(b.id).toBe(a.id);
    const drafts = await subjects(DEMO_MAILBOX.drafts);
    expect(drafts).toContain("Two");
    expect(drafts).not.toContain("One");
  });

  it("sends the draft a running save creates, and leaves no draft behind", async () => {
    const { sync, subjects } = await setup();
    void sync.save(2, DEMO_ACCOUNT.id, content("Draft"), undefined);
    await sync.send(2, DEMO_ACCOUNT.id, content("Final"), undefined);
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Draft");
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Final");
    expect(await subjects(DEMO_MAILBOX.sent)).toContain("Final");
  });

  it("discards the draft a running save creates", async () => {
    const { sync, subjects } = await setup();
    void sync.save(3, DEMO_ACCOUNT.id, content("Gone"), undefined);
    await sync.discard(3, DEMO_ACCOUNT.id, undefined);
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Gone");
  });

  it("uses the latest draft where every save changes its id, as over IMAP", async () => {
    const { sync, subjects, provider } = await setup();
    const saveDraft = provider.saveDraft.bind(provider);
    vi.spyOn(provider, "saveDraft").mockImplementation(async (draft) => {
      const { id, ...content } = draft;
      const saved = await saveDraft(content);
      if (id !== undefined) await provider.deleteDraft(id);
      return saved;
    });
    const { id } = await sync.save(
      1,
      DEMO_ACCOUNT.id,
      content("One"),
      undefined,
    );
    const second = await sync.save(1, DEMO_ACCOUNT.id, content("Two"), id);
    expect(second.id).not.toBe(id);
    // The composer still has the first id, whatever it does next.
    await sync.save(1, DEMO_ACCOUNT.id, content("Three"), id);
    expect(await subjects(DEMO_MAILBOX.drafts)).toContain("Three");
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Two");
    await sync.send(1, DEMO_ACCOUNT.id, content("Final"), id);
    expect(await subjects(DEMO_MAILBOX.sent)).toContain("Final");
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Three");
  });

  it("sends the same draft when trying again after a failure", async () => {
    const { sync, subjects, provider } = await setup();
    vi.spyOn(provider, "sendDraft").mockRejectedValueOnce(new Error("offline"));
    const mail = content("Once");
    await expect(
      sync.send(1, DEMO_ACCOUNT.id, mail, undefined),
    ).rejects.toThrow("offline");
    await sync.send(1, DEMO_ACCOUNT.id, mail, undefined);
    expect(
      (await subjects(DEMO_MAILBOX.sent)).filter((s) => s === "Once"),
    ).toHaveLength(1);
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Once");
  });

  it("never leaves a sent scheduled mail in Drafts, where it would go out again", async () => {
    const { sync, subjects, provider } = await setup();
    const messageId = await sync.schedule(
      1,
      DEMO_ACCOUNT.id,
      content("Report"),
      undefined,
      { sendAt: new Date("2026-10-18T11:59:00Z"), by: "dev1" },
    );
    vi.spyOn(provider, "sendDraft").mockResolvedValueOnce({
      messageId,
      copyFailed: new Error("Quota exceeded"),
    });
    const sent = await sync.sendScheduled(DEMO_ACCOUNT.id, messageId);
    expect(sent?.copyFailed).toBeInstanceOf(Error);
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Report");
  });

  it("goes on with the draft of a save that failed halfway", async () => {
    const { sync, subjects, provider } = await setup();
    const saveDraft = provider.saveDraft.bind(provider);
    vi.spyOn(provider, "saveDraft").mockImplementationOnce(async (draft) => {
      const saved = await saveDraft(draft);
      throw new MailError("network", "Upload failed", { draft: saved });
    });
    const save = (subject: string) =>
      sync.save(1, DEMO_ACCOUNT.id, content(subject), undefined);
    await expect(save("One")).rejects.toThrow("Upload failed");
    await save("Two");
    const drafts = await subjects(DEMO_MAILBOX.drafts);
    expect(drafts).toContain("Two");
    expect(drafts).not.toContain("One");

    // Sending straight away fails the same way, then sends that draft.
    vi.spyOn(provider, "saveDraft").mockImplementationOnce(async (draft) => {
      const saved = await saveDraft(draft);
      throw new MailError("network", "Upload failed", { draft: saved });
    });
    const send = () => sync.send(2, DEMO_ACCOUNT.id, content("Now"), undefined);
    await expect(send()).rejects.toThrow("Upload failed");
    await send();
    expect(await subjects(DEMO_MAILBOX.drafts)).not.toContain("Now");
  });

  describe("a scheduled mail that's due", () => {
    const due = { sendAt: new Date("2026-10-18T11:59:00Z"), by: "dev1" };

    it("isn't a failure when another tab sent it a moment before", async () => {
      const { sync, provider } = await setup();
      const mail = content("Report");
      const id = DEMO_ACCOUNT.id;
      const messageId = await sync.schedule(1, id, mail, undefined, due);
      const sendDraft = provider.sendDraft.bind(provider);
      const send = vi
        .spyOn(provider, "sendDraft")
        .mockImplementationOnce(async (draft) => {
          await sendDraft(draft);
          return sendDraft(draft);
        });
      await expect(sync.sendScheduled(id, messageId)).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("stays scheduled when sending fails, unless it may be out", async () => {
      const { sync, provider } = await setup();
      const id = DEMO_ACCOUNT.id;
      const messageId = await sync.schedule(
        1,
        id,
        content("Report"),
        undefined,
        due,
      );
      const send = vi.spyOn(provider, "sendDraft");
      send.mockRejectedValueOnce(new MailError("network", "Offline"));
      await expect(sync.sendScheduled(id, messageId)).rejects.toThrow(
        "Offline",
      );
      // The provider learns that it was scheduled, to keep it so.
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ schedule: due }),
      );
      expect(await subjectsOf(provider, "scheduled")).toEqual([
        ["Report", due.sendAt.toISOString()],
      ]);

      send.mockRejectedValueOnce(
        new MailError("network", "Lost", { reason: "sendUnconfirmed" }),
      );
      await expect(sync.sendScheduled(id, messageId)).rejects.toThrow("Lost");
      expect(await subjectsOf(provider, "scheduled")).toEqual([]);
      expect(await subjectsOf(provider, "drafts")).toContainEqual([
        "Report",
        undefined,
      ]);
    });
  });

  describe("another time for a mail the server holds", () => {
    const HOUR = 60 * 60_000;
    const at = (ms: number) => ({ sendAt: new Date(ms), by: "dev1" });

    async function held(sendAt: number) {
      const registry = new AccountRegistry({
        modules: [createDemoModule({ latencyMs: 0 })],
        storage: undefined,
      });
      await registry.add("demo");
      registry.addKnown(DEMO_WORK_ACCOUNT);
      const accountId = DEMO_WORK_ACCOUNT.id;
      const provider = registry.get(accountId)?.provider as FakeMailProvider;
      const sync = createDraftSync(createQueryClient(), registry);
      const messageId = await sync.schedule(
        1,
        accountId,
        content("Report"),
        undefined,
        at(sendAt),
      );
      return { sync, provider, accountId, messageId };
    }

    it("goes back to the old time if the new one fails", async () => {
      const was = at(Date.now() + HOUR);
      const { sync, provider, accountId, messageId } = await held(
        was.sendAt.getTime(),
      );
      vi.spyOn(provider, "scheduleDraft").mockRejectedValueOnce(
        new MailError("network", "Offline"),
      );
      await expect(
        sync.reschedule(accountId, messageId, at(Date.now() + 2 * HOUR), was),
      ).rejects.toThrow("Offline");
      expect(await subjectsOf(provider, "scheduled")).toEqual([
        ["Report", was.sendAt.toISOString()],
      ]);
    });

    it("says that it's only a draft if that fails too, or the old time is over", async () => {
      const was = at(Date.now() + HOUR);
      const { sync, provider, accountId, messageId } = await held(
        was.sendAt.getTime(),
      );
      const schedule = vi
        .spyOn(provider, "scheduleDraft")
        .mockRejectedValue(new MailError("network", "Offline"));
      const error: unknown = await sync
        .reschedule(accountId, messageId, at(Date.now() + 2 * HOUR), was)
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({ reason: "notScheduled" });
      const draft = (error as MailError).draft;
      expect(draft).toBeDefined();
      expect(schedule).toHaveBeenCalledTimes(2);
      if (draft)
        expect((await provider.getDraft(draft.id)).subject).toBe("Report");
    });

    it("takes a lost answer for what it is", async () => {
      const was = at(Date.now() + HOUR);
      const next = at(Date.now() + 2 * HOUR);
      const { sync, provider, accountId, messageId } = await held(
        was.sendAt.getTime(),
      );
      const scheduleDraft = provider.scheduleDraft.bind(provider);
      vi.spyOn(provider, "scheduleDraft").mockImplementationOnce(
        async (draft, schedule) => {
          await scheduleDraft(draft, schedule);
          throw new MailError("network", "No answer");
        },
      );
      await sync.reschedule(accountId, messageId, next, was);
      expect(await subjectsOf(provider, "scheduled")).toEqual([
        ["Report", next.sendAt.toISOString()],
      ]);
    });
  });
});

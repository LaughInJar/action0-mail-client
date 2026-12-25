import { describe, expect, it, vi } from "vitest";
import { AccountRegistry } from "../accounts/AccountRegistry";
import type { ComposerContent } from "../compose/session";
import { createDemoData, DEMO_MAILBOX } from "../providers/fake/demoData";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { createDemoModule, DEMO_ACCOUNT } from "../providers/fake/module";
import { createDraftSync } from "./drafts";
import { createQueryClient } from "./queryClient";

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
});

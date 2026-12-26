import { describe, expect, it } from "vitest";
import {
  asAddressBookId,
  EMPTY_FIELDS,
  type Contact,
  type ContactFields,
  type ContactSnapshot,
  type ParsedCard,
} from "../core/contacts";
import { createDemoContacts } from "../providers/fake/demoContacts";
import { FakeContactsProvider } from "../providers/fake/FakeContactsProvider";
import {
  previewImport,
  runImport,
  type ImportExisting,
  type ImportResult,
} from "./contactImport";
import type { ContactSource } from "./contacts";
import { queryKeys } from "./keys";
import { createQueryClient } from "./queryClient";

const BOOK = asAddressBookId("contacts");

const card = (
  name: string,
  changes: Partial<ContactFields> = {},
  groups: readonly string[] = [],
  photo?: Blob,
): ParsedCard => ({
  fields: {
    ...EMPTY_FIELDS,
    name: { given: name, middle: "", family: "" },
    ...changes,
  },
  displayName: name,
  groups,
  ...(photo ? { photo } : {}),
  card: "",
  more: false,
});

const email = (value: string) =>
  ({ emails: [{ value, kind: "other" }] }) as const;

/** The demo contacts, loaded, and an import into them. */
async function setup() {
  const provider = new FakeContactsProvider(createDemoContacts());
  const source: ContactSource = {
    key: "demo",
    kind: "account",
    label: "demo@example.com",
    provider,
  };
  const queryClient = createQueryClient();
  const key = queryKeys.contacts(source.key);
  queryClient.setQueryData(key, await provider.load(undefined));
  const shown = () => queryClient.getQueryData<ContactSnapshot>(key)!;
  return {
    provider,
    shown,
    stored: () => provider.load(undefined),
    run: (
      cards: readonly ParsedCard[],
      mode: ImportExisting = "merge",
      options: {
        readonly onProgress?: (done: number) => void;
        readonly signal?: AbortSignal;
      } = {},
    ): Promise<ImportResult> =>
      runImport(queryClient, {
        source,
        book: BOOK,
        cards,
        existing: previewImport(source, shown(), BOOK, cards, mode).existing,
        mode,
        ...options,
      }),
  };
}

const find = (snapshot: ContactSnapshot, name: string): Contact => {
  const contact = snapshot.contacts.find((one) => one.displayName === name);
  if (!contact) throw new Error(`no ${name}`);
  return contact;
};

/** What of a contact counts: everything but its version. */
const plain = ({ version: _version, ...contact }: Contact) => contact;

describe("importing contacts", () => {
  it("merges several cards of one contact, all of them", async () => {
    const { run, stored } = await setup();
    const before = find(await stored(), "Mia Steiner");
    const result = await run([
      card("Mia", {
        ...email("mia.steiner@example.com"),
        phones: [{ value: "+43 1 1", kind: "home" }],
      }),
      card("Mia S.", {
        ...email("mia.steiner@example.com"),
        websites: [{ value: "https://mia.example", kind: "home" }],
      }),
    ]);
    expect(result).toMatchObject({ created: 0, merged: 2, failed: 0 });
    const mia = find(await stored(), "Mia Steiner");
    expect(mia.phones.map((phone) => phone.value)).toEqual([
      "+43 650 777 1234",
      "+43 1 1",
    ]);
    expect(mia.websites.map((site) => site.value)).toEqual([
      "https://mia.example",
    ]);
    await result.undo();
    expect(plain(find(await stored(), "Mia Steiner"))).toEqual(plain(before));
  });

  it("keeps what's done when it's stopped while merging, with its undo", async () => {
    const { run, stored, shown } = await setup();
    const before = await stored();
    const stop = new AbortController();
    const result = await run(
      [
        card("Mia", {
          ...email("mia.steiner@example.com"),
          notes: "from the file",
        }),
        card("Felix", {
          ...email("felix.mayer@example.com"),
          notes: "from the file",
        }),
        card("Neu", email("neu@example.com")),
      ],
      "merge",
      {
        signal: stop.signal,
        onProgress: () => {
          stop.abort();
        },
      },
    );
    expect(result).toMatchObject({ merged: 1, created: 0, stopped: true });
    const after = await stored();
    expect(find(after, "Mia Steiner").notes).toContain("from the file");
    expect(find(after, "Felix Mayer").notes).not.toContain("from the file");
    // The list shows it as well.
    expect(find(shown(), "Mia Steiner").notes).toContain("from the file");
    await result.undo();
    expect((await stored()).contacts.map(plain)).toEqual(
      before.contacts.map(plain),
    );
  });

  it("creates only the groups cards that are imported need, and undo takes them back", async () => {
    const { run, stored } = await setup();
    const groups = async () =>
      (await stored()).groups.map((group) => group.name);
    const before = await groups();
    const cards = [
      card("Mia", email("mia.steiner@example.com"), ["Old school"]),
      card("Neu", email("neu@example.com"), ["Neighbours", "family"]),
    ];
    const result = await run(cards, "skip");
    expect(result).toMatchObject({ created: 1, skipped: 1 });
    // "family" is one that exists already.
    expect(await groups()).toEqual([...before, "Neighbours"]);
    await result.undo();
    expect(await groups()).toEqual(before);
    expect(
      (await stored()).contacts.map((one) => one.displayName),
    ).not.toContain("Neu");
  });

  it("keeps an imported group that has other contacts by now", async () => {
    const { run, stored, provider, shown } = await setup();
    const result = await run([
      card("Neu", email("neu@example.com"), ["Neighbours"]),
    ]);
    const group = (await stored()).groups.at(-1)!;
    const mia = find(shown(), "Mia Steiner");
    await provider.update(mia, { ...mia, groupIds: [group.id] });
    // As the list would after its next refresh.
    Object.assign(mia, { groupIds: [group.id] });
    await result.undo();
    expect((await stored()).groups.map((one) => one.name)).toContain(
      "Neighbours",
    );
  });

  it("goes on with an undo that failed", async () => {
    const { run, stored, provider } = await setup();
    const before = await stored();
    const result = await run([
      card("Mia", {
        ...email("mia.steiner@example.com"),
        notes: "from the file",
      }),
      card("Neu", email("neu@example.com"), ["Neighbours"]),
    ]);
    provider.failWrites = true;
    await expect(result.undo()).rejects.toThrow();
    provider.failWrites = false;
    await result.undo();
    const after = await stored();
    expect(after.contacts.map(plain)).toEqual(before.contacts.map(plain));
    expect(after.groups).toEqual(before.groups);
  });

  it("counts only the cards that lose something the way they're imported", async () => {
    const { shown } = await setup();
    const outlookLike = new FakeContactsProvider({
      ...createDemoContacts(),
      flavor: "outlook",
    });
    const source: ContactSource = {
      key: "demo",
      kind: "account",
      label: "demo@example.com",
      provider: outlookLike,
    };
    const lossy = (mode: ImportExisting) =>
      previewImport(
        source,
        shown(),
        BOOK,
        [
          card("Mia", {
            ...email("mia.steiner@example.com"),
            // A birthday without a year has no place in Outlook.
            birthday: { month: 7, day: 2 },
          }),
          card("Neu", email("neu@example.com")),
        ],
        mode,
      ).lossy;
    expect(lossy("skip")).toBe(0);
    expect(lossy("new")).toBe(1);
  });
});

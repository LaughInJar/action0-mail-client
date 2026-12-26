// @vitest-environment node
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { StaticAuthSession } from "../../auth/staticSession";
import type { ScopedSession } from "../../auth/types";
import {
  asAddressBookId,
  asContactGroupId,
  EMPTY_FIELDS,
  fieldsOf,
  type Contact,
  type ContactFields,
  type ContactSnapshot,
} from "../../core/contacts";
import { MailError } from "../../core/errors";
import { FakeGraph } from "../../test/graphServer";
import { birthdayOf, graphBirthday, GraphContactsProvider } from "./contacts";
import { GraphHttp } from "./http";

const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

function setup(options: { granted?: boolean; personal?: boolean } = {}) {
  const graph = new FakeGraph();
  server.use(...graph.handlers());
  let granted = options.granted ?? true;
  const listeners = new Set<() => void>();
  const session: ScopedSession = {
    hasScopes: () => granted,
    requestScopes: () => {
      granted = true;
      for (const listener of listeners) listener();
      return Promise.resolve();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const provider = new GraphContactsProvider(
    new GraphHttp({
      auth: new StaticAuthSession(),
      sleep: () => Promise.resolve(),
    }),
    session,
    { personal: options.personal ?? false },
  );
  return { graph, provider };
}

const DEFAULT = asAddressBookId("contacts");

const fields = (changes: Partial<ContactFields> = {}): ContactFields => ({
  ...EMPTY_FIELDS,
  name: { given: "Anna", middle: "", family: "Berger" },
  emails: [{ value: "anna@example.com", kind: "other" }],
  ...changes,
});

const byName = (snapshot: ContactSnapshot, name: string): Contact => {
  const found = snapshot.contacts.find((c) => c.displayName === name);
  if (!found) throw new Error(`no contact ${name}`);
  return found;
};

describe("GraphContactsProvider", () => {
  it("lists the default folder and its sub-folders with their contacts", async () => {
    const { graph, provider } = setup();
    graph.addContactFolder("suppliers-id", "Suppliers");
    graph.addContactFolder("print-id", "Print", "suppliers-id");
    graph.categories.push({ id: "c1", displayName: "Team", color: "preset7" });
    graph.addContact({
      givenName: "Anna",
      surname: "Berger",
      displayName: "Anna Berger",
      emailAddresses: [{ name: "Anna", address: "anna@example.com" }],
      mobilePhone: "+43 664 1",
      homePhones: ["+43 1 2"],
      businessPhones: ["+43 1 3", "+43 1 4"],
      companyName: "Berger & Partner",
      jobTitle: "Lead",
      homeAddress: {
        street: "Neubaugasse 12",
        city: "Vienna",
        postalCode: "1070",
        countryOrRegion: "Austria",
      },
      birthday: "1988-03-13T23:00:00Z",
      businessHomePage: "https://berger.example",
      personalNotes: "Calls in the morning.",
      categories: ["Team", "Old"],
    });
    graph.addContact({ displayName: "Kaiser" }, "print-id");

    const snapshot = await provider.load(undefined);

    expect(snapshot.addressBooks.map((book) => book.name)).toEqual([
      "Contacts",
      "Suppliers",
      "Print",
    ]);
    expect(snapshot.addressBooks[0]).toMatchObject({
      id: DEFAULT,
      isDefault: true,
    });
    const anna = byName(snapshot, "Anna Berger");
    expect(anna.addressBookId).toBe(DEFAULT);
    expect(anna.emails).toEqual([{ value: "anna@example.com", kind: "other" }]);
    expect(anna.phones.map((p) => p.kind)).toEqual([
      "mobile",
      "home",
      "work",
      "work",
    ]);
    expect(anna.addresses).toEqual([
      {
        street: "Neubaugasse 12",
        city: "Vienna",
        region: "",
        postalCode: "1070",
        country: "Austria",
        kind: "home",
      },
    ]);
    // Midnight in Vienna, stored as the evening before in UTC.
    expect(anna.birthday).toEqual({ year: 1988, month: 3, day: 14 });
    expect(anna.websites).toEqual([
      { value: "https://berger.example", kind: "work" },
    ]);
    expect(anna.groupIds).toEqual(["Team", "Old"]);
    expect(anna.photo).toEqual({ kind: "fetch" });
    expect(anna.version).toMatch(/^W\/"ck-/);
    expect(byName(snapshot, "Kaiser").addressBookId).toBe("print-id");
    // The category without a master entry shows too, without colour.
    expect(snapshot.groups).toEqual([
      { id: "Team", name: "Team", color: "#4cb4e7", colorId: "preset7" },
      { id: "Old", name: "Old" },
    ]);
  });

  it("brings what changed since the last load, through delta links", async () => {
    const { graph, provider } = setup();
    graph.addContactFolder("suppliers-id", "Suppliers");
    const anna = graph.addContact({ displayName: "Anna", givenName: "Anna" });
    const max = graph.addContact({ displayName: "Max", givenName: "Max" });
    const first = await provider.load(undefined);
    expect(first.contacts).toHaveLength(2);

    graph.changeContact(anna.id, { displayName: "Anna B." });
    graph.removeContact(max.id);
    graph.addContact({ displayName: "Lena" }, "suppliers-id");
    const before = graph.seen.length;
    const second = await provider.load(first);

    expect(second.contacts.map((c) => c.displayName).sort()).toEqual([
      "Anna B.",
      "Lena",
    ]);
    // Only delta rounds with a token, no new listing.
    const lists = graph.seen
      .slice(before)
      .filter((r) => /contacts(\/delta)?$/.test(r.path));
    expect(lists.every((r) => r.query.has("$deltatoken"))).toBe(true);
  });

  it("follows the pages of a delta round", async () => {
    const { graph, provider } = setup();
    for (let n = 0; n < 205; n++) graph.addContact({ displayName: `P${n}` });
    const snapshot = await provider.load(undefined);
    expect(snapshot.contacts).toHaveLength(205);
    expect(
      graph.requests("GET", /contactFolders\/contacts-id\/contacts\/delta/),
    ).toHaveLength(2);
  });

  it("loads everything again when a delta link expired or delta is refused", async () => {
    const { graph, provider } = setup();
    graph.addContact({ displayName: "Anna" });
    const first = await provider.load(undefined);
    graph.addContact({ displayName: "Max" });
    graph.expireContactDelta = true;
    const second = await provider.load(first);
    expect(second.contacts).toHaveLength(2);

    graph.contactDeltaFails = true;
    graph.addContact({ displayName: "Lena" });
    const third = await provider.load(second);
    expect(third.contacts).toHaveLength(3);
    expect(graph.requests("GET", /^me\/contacts$/).length).toBeGreaterThan(0);
  });

  it("lists the default folder plainly while its id is unknown", async () => {
    const { graph, provider } = setup();
    const snapshot = await provider.load(undefined);
    expect(snapshot.contacts).toEqual([]);
    expect(snapshot.addressBooks.map((book) => book.id)).toEqual([DEFAULT]);
    expect(graph.requests("GET", /delta$/)).toHaveLength(0);
  });

  it("creates contacts with their photo, and undo deletes them", async () => {
    const { graph, provider } = setup();
    const photo = new Blob(["jpeg"], { type: "image/jpeg" });
    const write = await provider.create(DEFAULT, {
      fields: fields({
        phones: [
          { value: "1", kind: "mobile" },
          { value: "2", kind: "other" },
        ],
        birthday: { year: 1990, month: 5, day: 1 },
        groupIds: [asContactGroupId("Team")],
      }),
      photo,
    });

    const stored = graph.contacts[0];
    expect(stored).toMatchObject({
      displayName: "Anna Berger",
      givenName: "Anna",
      surname: "Berger",
      mobilePhone: "1",
      // "other" has no place in Outlook: it goes where there's room.
      homePhones: ["2"],
      birthday: "1990-05-01T11:59:00Z",
      categories: ["Team"],
      emailAddresses: [{ address: "anna@example.com", name: "Anna Berger" }],
    });
    expect(await stored?.photo?.text()).toBe("jpeg");
    expect(write.contact.birthday).toEqual({ year: 1990, month: 5, day: 1 });
    expect(await provider.photo(write.contact)).toBeInstanceOf(Blob);

    await write.undo();
    expect(graph.contacts).toEqual([]);
  });

  it("creates many through $batch, into a folder, with progress", async () => {
    const { graph, provider } = setup();
    graph.addContactFolder("suppliers-id", "Suppliers");
    const progress: number[] = [];
    const results = await provider.createMany(
      asAddressBookId("suppliers-id"),
      Array.from({ length: 25 }, (_, n) => ({
        fields: fields({
          name: { given: `P${String(n)}`, middle: "", family: "" },
        }),
      })),
      { onProgress: (done) => progress.push(done) },
    );
    expect(results).toHaveLength(25);
    expect(results.every((r) => !(r instanceof MailError))).toBe(true);
    expect(progress).toEqual([20, 25]);
    expect(
      graph.contacts.every((c) => c.parentFolderId === "suppliers-id"),
    ).toBe(true);
    expect(graph.requests("POST", /contacts$/).every((r) => r.batched)).toBe(
      true,
    );
  });

  it("changes only what changed, with If-Match, and undo puts it back", async () => {
    const { graph, provider } = setup();
    graph.addContact({
      givenName: "Anna",
      surname: "Berger",
      displayName: "Anna Berger",
      emailAddresses: [{ address: "anna@example.com" }],
      jobTitle: "Lead",
      spouseName: "Max",
    } as never);
    const anna = byName(await provider.load(undefined), "Anna Berger");

    const write = await provider.update(anna, {
      ...fieldsOf(anna),
      organization: { company: "", title: "Head", department: "" },
      notes: "New note",
    });

    const patch = graph.requests("PATCH", /^me\/contacts\//)[0];
    expect(patch?.body).toEqual({
      companyName: null,
      jobTitle: "Head",
      department: null,
      personalNotes: "New note",
    });
    expect(patch?.headers["if-match"]).toBe(anna.version);
    expect(write.contact.organization.title).toBe("Head");
    expect(graph.contacts[0]).toMatchObject({ spouseName: "Max" });

    const back = await write.undo();
    expect(back?.organization.title).toBe("Lead");
    expect(graph.contacts[0]?.personalNotes).toBe("");
  });

  it("renames the display name with the name", async () => {
    const { graph, provider } = setup();
    graph.addContact({
      givenName: "Anna",
      surname: "Berger",
      displayName: "Anna Berger",
    });
    const anna = byName(await provider.load(undefined), "Anna Berger");
    await provider.update(anna, {
      ...fieldsOf(anna),
      name: { given: "Anna", middle: "", family: "Huber" },
    });
    expect(graph.contacts[0]).toMatchObject({
      surname: "Huber",
      displayName: "Anna Huber",
    });
  });

  it("says when a contact changed elsewhere or is gone", async () => {
    const { graph, provider } = setup();
    const stored = graph.addContact({ displayName: "Anna", givenName: "Anna" });
    const anna = byName(await provider.load(undefined), "Anna");
    graph.changeContact(stored.id, { jobTitle: "Elsewhere" });

    const changed = await provider
      .update(anna, { ...fieldsOf(anna), notes: "x" })
      .catch((error: unknown) => error);
    expect(changed).toMatchObject({ reason: "contactChanged", status: 412 });

    graph.removeContact(stored.id);
    const gone = await provider
      .update(withoutVersion(anna), { ...fieldsOf(anna), notes: "x" })
      .catch((error: unknown) => error);
    expect(gone).toMatchObject({ code: "not-found", reason: "contactGone" });
  });

  it("deletes contacts and brings them back whole, photo included", async () => {
    const { graph, provider } = setup();
    graph.addContactFolder("suppliers-id", "Suppliers");
    const stored = graph.addContact(
      {
        givenName: "Anna",
        displayName: "Anna",
        spouseName: "Max",
        categories: ["Team"],
      } as never,
      "suppliers-id",
    );
    stored.photo = new Blob(["png"], { type: "image/png" });
    graph.addContact({ displayName: "Max", givenName: "Max" });
    const snapshot = await provider.load(undefined);

    const removal = await provider.remove(snapshot.contacts);
    expect(graph.contacts).toEqual([]);

    const restored = await removal.undo();
    expect(restored.contacts.map((c) => c.displayName).sort()).toEqual([
      "Anna",
      "Max",
    ]);
    const anna = graph.contacts.find((c) => c.displayName === "Anna");
    expect(anna).toMatchObject({
      parentFolderId: "suppliers-id",
      spouseName: "Max",
      categories: ["Team"],
    });
    expect(anna?.id).not.toBe(stored.id);
    expect(await anna?.photo?.text()).toBe("png");
    expect(
      restored.contacts.find((c) => c.displayName === "Anna")?.addressBookId,
    ).toBe("suppliers-id");
  });

  it("deletes a contact that's already gone without complaint", async () => {
    const { graph, provider } = setup();
    const stored = graph.addContact({ displayName: "Anna" });
    const anna = byName(await provider.load(undefined), "Anna");
    graph.removeContact(stored.id);
    await expect(provider.remove([anna])).resolves.toBeDefined();
  });

  it("keeps what it deleted when others can't be, and undo brings that back", async () => {
    const { graph, provider } = setup();
    graph.addContact({ displayName: "Anna", givenName: "Anna" });
    const max = graph.addContact({ displayName: "Max", givenName: "Max" });
    graph.addContact({ displayName: "Paul", givenName: "Paul" });
    const { contacts } = await provider.load(undefined);
    graph.failures.set(`DELETE me/contacts/${max.id}`, 423);

    const removal = await provider.remove(contacts);
    expect(removal.failed).toMatchObject([
      { contact: { displayName: "Max" }, error: { status: 423 } },
    ]);
    expect(graph.contacts.map((c) => c.displayName)).toEqual(["Max"]);
    const back = await removal.undo();
    expect(back.contacts.map((c) => c.displayName)).toEqual(["Anna", "Paul"]);
    expect(graph.contacts).toHaveLength(3);
  });

  it("doesn't delete a contact it can't read first", async () => {
    const { graph, provider } = setup();
    graph.addContact({ displayName: "Anna", givenName: "Anna" });
    const max = graph.addContact({ displayName: "Max", givenName: "Max" });
    const { contacts } = await provider.load(undefined);
    graph.failures.set(`GET me/contacts/${max.id}`, 423);
    const removal = await provider.remove(contacts);
    expect(removal.failed.map((one) => one.contact.displayName)).toEqual([
      "Max",
    ]);
    expect(graph.contacts.map((c) => c.displayName)).toEqual(["Max"]);
  });

  it("goes on with an undo that failed halfway, without doubling anything", async () => {
    const { graph, provider } = setup();
    graph.addContactFolder("suppliers-id", "Suppliers");
    graph.addContact({ displayName: "Anna", givenName: "Anna" });
    graph.addContact({ displayName: "Max", givenName: "Max" }, "suppliers-id");
    const { contacts } = await provider.load(undefined);
    const removal = await provider.remove(contacts);
    graph.failures.set("POST me/contactFolders/suppliers-id/contacts", 423);
    await expect(removal.undo()).rejects.toMatchObject({ status: 423 });
    expect(graph.contacts.map((c) => c.displayName)).toEqual(["Anna"]);
    const back = await removal.undo();
    expect(back.contacts.map((c) => c.displayName)).toEqual(["Anna", "Max"]);
    expect(graph.contacts.map((c) => c.displayName)).toEqual(["Anna", "Max"]);
  });

  it("merges contacts with what action0 doesn't show and the photo", async () => {
    const { graph, provider } = setup();
    const kept = graph.addContact({
      displayName: "Anna",
      givenName: "Anna",
      spouseName: "Peter",
      children: ["Lea"],
    } as never);
    const other = graph.addContact({
      displayName: "Anna B.",
      givenName: "Anna",
      mobilePhone: "1",
      spouseName: "Paul",
      manager: "Eva",
      children: ["Lea", "Tim"],
    } as never);
    other.photo = new Blob(["png"], { type: "image/png" });
    const snapshot = await provider.load(undefined);
    const keep = byName(snapshot, "Anna");
    const write = await provider.mergeInto(
      keep,
      [byName(snapshot, "Anna B.")],
      { ...fieldsOf(keep), phones: [{ value: "1", kind: "mobile" }] },
    );
    expect(write.photoError).toBeUndefined();
    expect(kept).toMatchObject({
      mobilePhone: "1",
      spouseName: "Peter",
      manager: "Eva",
      children: ["Lea", "Tim"],
    });
    expect(await kept.photo?.text()).toBe("png");
    // Only the kept one is written.
    expect(graph.contacts).toHaveLength(2);

    await write.undo();
    expect(kept).toMatchObject({
      spouseName: "Peter",
      manager: null,
      children: ["Lea"],
    });
    expect(kept.mobilePhone ?? null).toBeNull();
  });

  it("merges on personal accounts too, saying that the photo stays behind", async () => {
    const { graph, provider } = setup({ personal: true });
    graph.addContact({ displayName: "Anna", givenName: "Anna" });
    const other = graph.addContact({ displayName: "Max", givenName: "Max" });
    other.photo = new Blob(["png"], { type: "image/png" });
    const snapshot = await provider.load(undefined);
    const keep = byName(snapshot, "Anna");
    const write = await provider.mergeInto(keep, [byName(snapshot, "Max")], {
      ...fieldsOf(keep),
      notes: "merged",
    });
    expect(write.contact.notes).toBe("merged");
    expect(write.photoError).toBeInstanceOf(MailError);
  });

  it("keeps a new contact whose photo can't be stored", async () => {
    const { graph, provider } = setup();
    graph.failures.set("PUT me/contacts/contact-1/photo/$value", 413);
    const write = await provider.create(DEFAULT, {
      fields: fields(),
      photo: new Blob(["jpeg"], { type: "image/jpeg" }),
    });
    expect(graph.contacts.map((c) => c.id)).toEqual(["contact-1"]);
    expect(write.contact.displayName).toBe("Anna Berger");
    expect(write.photoError).toMatchObject({ status: 413 });
  });

  it("finishes the batch under way when an import is stopped", async () => {
    const { graph, provider } = setup();
    const stop = new AbortController();
    const results = await provider.createMany(
      DEFAULT,
      Array.from({ length: 45 }, () => ({ fields: fields() })),
      {
        signal: stop.signal,
        onProgress: () => {
          stop.abort();
        },
      },
    );
    expect(results).toHaveLength(20);
    expect(graph.contacts).toHaveLength(20);
  });

  it("creates groups as categories, and finds existing ones", async () => {
    const { graph, provider } = setup();
    const team = await provider.createGroup(" Team ");
    expect(team).toMatchObject({ id: "Team", name: "Team" });
    expect(team.color).toMatch(/^#/);
    expect(graph.categories.map((c) => c.displayName)).toEqual(["Team"]);
    expect(team.existed).toBeUndefined();
    await expect(provider.createGroup("Team")).resolves.toMatchObject({
      name: "Team",
      // Not this call's: nothing to take back later.
      existed: true,
    });
  });

  it("has no photo where Outlook has none", async () => {
    const { graph, provider } = setup();
    graph.addContact({ displayName: "Anna" });
    const anna = byName(await provider.load(undefined), "Anna");
    await expect(provider.photo(anna)).resolves.toBeUndefined();
  });

  it("asks for access through the session", async () => {
    const { provider } = setup({ granted: false });
    expect(provider.access()).toBe("missing");
    let told = 0;
    provider.subscribe(() => told++);
    await provider.requestAccess();
    expect(provider.access()).toBe("granted");
    expect(told).toBe(1);
  });
});

describe("GraphContactsProvider categories and photos", () => {
  it("offers Outlook's 25 colours, no renaming, and photos only on work accounts", () => {
    const work = setup().provider.capabilities;
    expect(work.renameGroups).toBe(false);
    expect(work.emptyGroups).toBe(true);
    expect(work.groupColors).toHaveLength(25);
    expect(work.groupColors?.[7]).toEqual({
      id: "preset7",
      color: expect.stringMatching(/^#/) as unknown,
    });
    expect(work.photos).toEqual({ change: true, remove: false });
    expect(setup({ personal: true }).provider.capabilities.photos).toEqual({
      change: false,
      remove: false,
    });
  });

  it("changes a category's colour, and undo puts the old one back", async () => {
    const { graph, provider } = setup();
    graph.categories.push({ id: "c1", displayName: "Team", color: "preset7" });
    const { groups } = await provider.load(undefined);
    const team = groups.find((group) => group.id === "Team");
    if (!team) throw new Error("no Team");
    expect(team.colorId).toBe("preset7");
    const write = await provider.setGroupColor(team, "preset2");
    expect(write.group).toMatchObject({ id: "Team", colorId: "preset2" });
    expect(graph.categories[0]?.color).toBe("preset2");
    await write.undo();
    expect(graph.categories[0]?.color).toBe("preset7");
  });

  it("deletes a category, keeping it on contacts, and undo makes it again", async () => {
    const { graph, provider } = setup();
    graph.categories.push({ id: "c1", displayName: "Team", color: "preset7" });
    graph.addContact({ displayName: "Anna", categories: ["Team"] });
    const removal = await provider.deleteGroup({
      id: asContactGroupId("Team"),
      name: "Team",
    });
    expect(graph.categories).toEqual([]);
    expect(graph.contacts[0]?.categories).toEqual(["Team"]);
    const back = await removal.undo();
    expect(back).toMatchObject({ id: "Team", colorId: "preset7" });
    expect(graph.categories.map((c) => [c.displayName, c.color])).toEqual([
      ["Team", "preset7"],
    ]);
  });

  it("sets a photo with undo to the old one, and refuses what Graph can't do", async () => {
    const { graph, provider } = setup();
    graph.addContact({
      displayName: "Anna",
      photo: new Blob(["old"], { type: "image/jpeg" }),
    });
    graph.addContact({ displayName: "Max" });
    const loaded = await provider.load(undefined);
    const anna = byName(loaded, "Anna");
    const write = await provider.setPhoto(
      anna,
      new Blob(["new"], { type: "image/jpeg" }),
    );
    expect(write.contact.id).toBe(anna.id);
    expect(await graph.contacts[0]?.photo?.text()).toBe("new");
    await write.undo();
    expect(await graph.contacts[0]?.photo?.text()).toBe("old");

    // No photo before: Graph can't remove the new one again.
    const max = byName(loaded, "Max");
    const first = await provider.setPhoto(
      max,
      new Blob(["max"], { type: "image/jpeg" }),
    );
    await expect(first.undo()).rejects.toBeInstanceOf(MailError);
    await expect(provider.setPhoto(anna, null)).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(
      setup({ personal: true }).provider.setPhoto(
        anna,
        new Blob(["x"], { type: "image/jpeg" }),
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("Outlook birthdays", () => {
  it("reads the nearest day, whatever time zone wrote it", () => {
    expect(birthdayOf("1988-03-13T23:00:00Z")).toEqual({
      year: 1988,
      month: 3,
      day: 14,
    });
    expect(birthdayOf("1988-03-14T11:59:00Z")).toEqual({
      year: 1988,
      month: 3,
      day: 14,
    });
    expect(birthdayOf("1988-03-14T05:00:00Z")).toEqual({
      year: 1988,
      month: 3,
      day: 14,
    });
    expect(birthdayOf(null)).toBeUndefined();
  });

  it("writes just before noon, and nothing without a year", () => {
    expect(graphBirthday({ year: 1988, month: 3, day: 14 })).toBe(
      "1988-03-14T11:59:00Z",
    );
    expect(graphBirthday({ month: 3, day: 14 })).toBeNull();
  });
});

/** A contact as if read without a version (no `If-Match`). */
function withoutVersion(contact: Contact): Contact {
  const { version: _version, ...rest } = contact;
  return rest;
}

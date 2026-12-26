import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fieldsOf, type Contact, type ContactFields } from "../core/contacts";
import { MailError } from "../core/errors";
import { queryKeys } from "../data/keys";
import type { FakeContactsProvider } from "../providers/fake/FakeContactsProvider";
import { demoHash, renderApp } from "../test/renderApp";

// jsdom has no canvas and loads no images: stand-ins for the cropper's helpers.
vi.mock("./contacts/photoCrop", () => ({
  loadPicture: () =>
    Promise.resolve({
      url: "blob:picture",
      width: 400,
      height: 300,
      image: {} as HTMLImageElement,
    }),
  releasePicture: () => undefined,
  cropPicture: () =>
    Promise.resolve(new Blob(["jpeg"], { type: "image/jpeg" })),
}));

vi.setConfig({ testTimeout: 15_000 });

type User = ReturnType<typeof renderApp>["user"];
type Services = ReturnType<typeof renderApp>["services"];

const CONTACTS = "#/contacts/all";

const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const toastButton = (user: User, name: string | RegExp) =>
  user.click(
    within(
      screen.getByText(/./, { selector: "div[aria-live] span" }).parentElement!,
    ).getByRole("button", { name }),
  );
const dialog = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const question = (name: string) =>
  screen.findByRole("alertdialog", { name }, { timeout: 5000 });
const row = async (name: string | RegExp) =>
  within(await screen.findByRole("listbox")).findByRole("option", { name });
const contactHeading = (name: string) =>
  screen.findByRole("heading", { level: 2, name });
const sidebar = () => screen.getByRole("navigation", { name: "Contacts" });
const save = async (user: User, editor: HTMLElement) =>
  user.click(within(editor).getByRole("button", { name: "Save" }));

/** The contacts of an account, as its server has them. */
function serverOf(services: Services, account = 0) {
  const provider = services.registry.list()[account]
    ?.contacts as FakeContactsProvider;
  const all = async () => (await provider.load(undefined)).contacts;
  const named = async (name: string): Promise<Contact> => {
    const found = (await all()).find((one) => one.displayName === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
  };
  return {
    provider,
    all,
    named,
    /** Another device changes a contact. */
    change: async (name: string, fields: Partial<ContactFields>) => {
      const contact = await named(name);
      await provider.update(contact, { ...fieldsOf(contact), ...fields });
    },
  };
}

/** Opens a contact in the editor. */
async function edit(user: User, name: string) {
  await user.click(await row(new RegExp(name)));
  await contactHeading(name);
  await user.keyboard("e");
  return dialog("Edit contact");
}

/** Picks and crops a photo in the editor. */
async function choosePhoto(user: User, editor: HTMLElement) {
  const input = editor.ownerDocument.querySelector<HTMLInputElement>(
    'input[type="file"][accept="image/*"]',
  );
  await user.upload(input!, new File(["png"], "me.png", { type: "image/png" }));
  const cropper = await dialog("Fit the photo");
  await user.click(within(cropper).getByRole("button", { name: "Use" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Fit the photo" })).toBeNull();
  });
}

/** Loads the contacts again, as every few minutes and on coming back. */
async function refresh(services: Services) {
  await act(() =>
    Promise.all(
      services.registry.list().map((handle) =>
        services.queryClient.invalidateQueries({
          queryKey: queryKeys.contacts(handle.account.id),
        }),
      ),
    ),
  );
}

describe("a contact changed elsewhere while it's edited", () => {
  it("keeps both changes, without asking", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Mia Steiner");
    await user.type(within(editor).getByLabelText("Nickname"), "Mimi");
    await server.change("Mia Steiner", {
      phones: [
        { value: "+43 650 777 1234", kind: "mobile" },
        { value: "+43 1 555", kind: "work" },
      ],
    });
    await save(user, editor);
    await toastText("Saved Mia Steiner");
    const mia = await server.named("Mia Steiner");
    expect(mia.nickname).toBe("Mimi");
    expect(mia.phones.map((phone) => phone.value)).toEqual([
      "+43 650 777 1234",
      "+43 1 555",
    ]);
    // Undo only takes back what was changed here.
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect((await server.named("Mia Steiner")).nickname).toBe("");
    });
    expect((await server.named("Mia Steiner")).phones).toHaveLength(2);
  });

  it("asks when the same detail was changed, and does what's chosen", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Jonas Gruber");
    const company = within(editor).getByLabelText("Company");
    await user.clear(company);
    await user.type(company, "Gruber & Co");
    await server.change("Jonas Gruber", {
      organization: {
        company: "Gruber AG",
        title: "Designer",
        department: "",
      },
      notes: "New office",
    });
    await save(user, editor);
    let asked = await question("Changed somewhere else too");
    expect(asked).toHaveTextContent(
      "Company: here “Gruber & Co”, elsewhere “Gruber AG”.",
    );
    // The default: back to the editor, with what was typed.
    await user.click(
      within(asked).getByRole("button", { name: "Keep editing" }),
    );
    expect(
      within(await dialog("Edit contact")).getByLabelText("Company"),
    ).toHaveValue("Gruber & Co");
    expect((await server.named("Jonas Gruber")).organization.company).toBe(
      "Gruber AG",
    );
    await save(user, await dialog("Edit contact"));
    asked = await question("Changed somewhere else too");
    await user.click(within(asked).getByRole("button", { name: "Save mine" }));
    await toastText("Saved Jonas Gruber");
    expect(await server.named("Jonas Gruber")).toMatchObject({
      organization: { company: "Gruber & Co", title: "Designer" },
      notes: "New office",
    });
  });

  it("keeps the editor's text when the list loads the other version meanwhile", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Jonas Gruber");
    await user.type(within(editor).getByLabelText("Nickname"), "Joni");
    await server.change("Jonas Gruber", { notes: "New office" });
    await refresh(services);
    expect(within(editor).getByLabelText("Nickname")).toHaveValue("Joni");
    await save(user, editor);
    await toastText("Saved Jonas Gruber");
    expect(await server.named("Jonas Gruber")).toMatchObject({
      nickname: "Joni",
      notes: "New office",
    });
  });

  it("doesn't close the editor when it was deleted, and saving creates it again", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Jonas Gruber");
    await user.type(within(editor).getByLabelText("Nickname"), "Joni");
    await server.provider.remove([await server.named("Jonas Gruber")]);
    await refresh(services);
    expect(
      await within(editor).findByText(/deleted somewhere else meanwhile/),
    ).toBeVisible();
    expect(within(editor).getByLabelText("Nickname")).toHaveValue("Joni");
    await save(user, editor);
    await toastText("Added Jonas Gruber");
    expect(await server.named("Jonas Gruber")).toMatchObject({
      nickname: "Joni",
      organization: { company: "Gruber Design" },
    });
    await contactHeading("Jonas Gruber");
  });

  it("creates it again too when only saving finds out", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Jonas Gruber");
    await user.type(within(editor).getByLabelText("Nickname"), "Joni");
    await server.provider.remove([await server.named("Jonas Gruber")]);
    await save(user, editor);
    await toastText("Added Jonas Gruber");
    expect((await server.named("Jonas Gruber")).nickname).toBe("Joni");
  });
});

describe("photos that can't be stored", () => {
  it("keeps a new contact, once, and sends the photo again", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    await row(/Anna Berger/);
    await user.keyboard("c");
    const editor = await dialog("New contact");
    await user.type(within(editor).getByLabelText("First name"), "Zoe");
    await choosePhoto(user, editor);
    server.provider.failPhotos = true;
    await save(user, editor);
    await toastText(/^Saved Zoe, but not the photo:/);
    await contactHeading("Zoe");
    await toastButton(user, "Send photo again");
    // Still not: it says so again.
    await toastText(/^Saved Zoe, but not the photo:/);
    server.provider.failPhotos = false;
    await toastButton(user, "Send photo again");
    await toastText("The photo is saved");
    expect((await server.named("Zoe")).photo).toBeDefined();
    expect(
      (await server.all()).filter((one) => one.displayName === "Zoe"),
    ).toHaveLength(1);
  });

  it("keeps an edited contact's other changes, with their undo", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Felix Mayer");
    await user.type(within(editor).getByLabelText("Nickname"), "Lix");
    await choosePhoto(user, editor);
    server.provider.failPhotos = true;
    await save(user, editor);
    await toastText(/^Saved Felix Mayer, but not the photo:/);
    expect((await server.named("Felix Mayer")).nickname).toBe("Lix");
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect((await server.named("Felix Mayer")).nickname).toBe("");
    });
  });

  it("undoes the fields and the photo of one save together", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Felix Mayer");
    await user.type(within(editor).getByLabelText("Nickname"), "Lix");
    await choosePhoto(user, editor);
    await save(user, editor);
    await toastText("Saved Felix Mayer");
    expect(await server.named("Felix Mayer")).toMatchObject({
      nickname: "Lix",
      photo: {},
    });
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect((await server.named("Felix Mayer")).nickname).toBe("");
    });
    expect((await server.named("Felix Mayer")).photo).toBeUndefined();
  });
});

describe("deleting and merging that only partly works", () => {
  /** Selects two neighbours in the list. */
  const selectTwo = async (user: User, first: RegExp) => {
    await screen.findAllByRole("option", { name: first });
    await user.click(
      within(await screen.findByRole("listbox")).getAllByRole("option", {
        name: first,
      })[0]!,
    );
    await user.keyboard("x");
    await user.keyboard("{Shift>}j{/Shift}");
    await screen.findByText("2 selected");
  };

  it("says which contacts are left, and tries a failed undo again", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    await row(/Clara Pichler/);
    server.provider.undeletable.add("David Fischer");
    await selectTwo(user, /Clara Pichler/);
    await user.keyboard("{Delete}");
    await toastText(/^Deleted Clara Pichler\. 1 contact couldn’t be deleted:/);
    expect(await row(/David Fischer/)).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Clara Pichler/ })).toBeNull();

    server.provider.failWrites = true;
    await toastButton(user, /Undo/);
    await toastText(/^Couldn’t undo:/);
    server.provider.failWrites = false;
    await toastButton(user, "Try again");
    await toastText("Everything is back");
    expect(await row(/Clara Pichler/)).toBeInTheDocument();
  });

  it("keeps the merged contact when a duplicate can't be deleted", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    server.provider.undeletable.add("Sophie Wagner");
    await selectTwo(user, /Sophie Wagner/);
    await user.click(screen.getByRole("button", { name: "Merge" }));
    await toastText(
      /^Merged into Sophie Wagner\. 1 duplicate couldn’t be deleted:/,
    );
    const sophies = (await server.all()).filter(
      (one) => one.displayName === "Sophie Wagner",
    );
    expect(sophies).toHaveLength(2);
    expect(sophies.some((one) => one.phones.length && one.nickname)).toBe(true);
  });

  it("says in one message what Merge all couldn't merge", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    await row(/Anna Berger/);
    await user.click(
      within(sidebar()).getByRole("button", {
        name: "More for demo@example.com",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Find duplicates" }),
    );
    const duplicates = await dialog("Duplicates in demo@example.com");
    const mergeInto = server.provider.mergeInto.bind(server.provider);
    vi.spyOn(server.provider, "mergeInto").mockImplementation(
      (keep, others, fields) =>
        keep.displayName === "Lukas Hofer"
          ? Promise.reject(new MailError("network", "offline"))
          : mergeInto(keep, others, fields),
    );
    await user.click(
      within(duplicates).getByRole("button", { name: /^Merge all/ }),
    );
    await toastText(/^Merged 1 set of duplicates\. 1 set couldn’t be merged:/);
    const names = (await server.all()).map((one) => one.displayName);
    expect(names.filter((name) => name === "Sophie Wagner")).toHaveLength(1);
    expect(names.filter((name) => name === "Lukas Hofer")).toHaveLength(2);
  });

  it("asks before merging drops values the account has no room for", async () => {
    const { user, services } = renderApp({ hash: CONTACTS, workAccount: true });
    const server = serverOf(services, 1);
    // Outlook keeps one website: a second one has no place.
    await server.change("Priya Nair", {
      websites: [{ value: "https://priya.example", kind: "work" }],
    });
    await server.change("Tom Brandt", {
      websites: [{ value: "https://tom.example", kind: "work" }],
    });
    await refresh(services);
    await user.click(await row(/Tom Brandt/));
    await user.keyboard("x");
    await user.keyboard("{Control>}");
    await user.click(await row(/Priya Nair/));
    await user.keyboard("{/Control}");
    await screen.findByText("2 selected");
    await user.click(screen.getByRole("button", { name: "Merge" }));
    let asked = await question("Not everything fits");
    expect(asked).toHaveTextContent(
      /Left out: https:\/\/(tom|priya)\.example\./,
    );
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    // Nothing happened, and the selection is still there.
    expect(screen.getByText("2 selected")).toBeVisible();
    expect((await server.named("Tom Brandt")).id).toBeDefined();
    expect((await server.named("Priya Nair")).id).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Merge" }));
    asked = await question("Not everything fits");
    await user.click(
      within(asked).getByRole("button", { name: "Merge anyway" }),
    );
    await toastText(/^Merged into/);
  });

  it("says before saving what the chosen account has no room for", async () => {
    const { user, services } = renderApp({ hash: CONTACTS, workAccount: true });
    await row(/Anna Berger/);
    await user.keyboard("c");
    const editor = await dialog("New contact");
    await user.type(within(editor).getByLabelText("First name"), "Zoe");
    for (const [index, address] of [
      "https://one.example",
      "https://two.example",
    ].entries()) {
      await user.click(
        within(editor).getByRole("button", { name: "+ Add website" }),
      );
      await user.type(
        within(editor).getAllByRole("textbox", { name: "Website" })[index]!,
        address,
      );
    }
    const target = within(editor).getByLabelText<HTMLSelectElement>("Save to");
    const demo = target.value;
    const work = [...target.options].find((option) => option.value !== demo)!;
    expect(within(editor).queryByText(/has no room for/)).toBeNull();
    await user.selectOptions(target, work.value);
    expect(
      within(editor).getByText(
        "This account has no room for: https://two.example. That won’t be saved.",
      ),
    ).toBeVisible();
    await user.selectOptions(target, demo);
    expect(within(editor).queryByText(/has no room for/)).toBeNull();
    await user.selectOptions(target, work.value);
    await save(user, editor);
    await toastText("Added Zoe");
    expect((await serverOf(services, 1).named("Zoe")).websites).toHaveLength(1);
  });
});

describe("contacts that can't be loaded", () => {
  it("doesn't offer a new contact for someone who may be there already", async () => {
    const { user, services } = renderApp({
      hash: demoHash("inbox", "welcome"),
    });
    await screen.findByRole("heading", {
      level: 1,
      name: "Welcome to the demo",
    });
    const load = vi
      .spyOn(serverOf(services).provider, "load")
      .mockRejectedValue(new MailError("auth-required", "expired"));
    await user.click(screen.getByRole("button", { name: "action0" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Add to contacts" }),
    );
    await toastText(/^Contacts couldn’t be loaded:/);
    expect(screen.queryByRole("dialog", { name: "New contact" })).toBeNull();
    load.mockRestore();
    await user.click(screen.getByRole("button", { name: "action0" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Add to contacts" }),
    );
    await dialog("New contact");
  });
});

describe("new groups when something fails", () => {
  it("doesn't leave a new group behind when the contact can't be saved", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    const editor = await edit(user, "Jonas Gruber");
    await user.type(
      within(editor).getByRole("textbox", { name: "New group" }),
      "Architects",
    );
    await user.click(within(editor).getByRole("button", { name: "Add" }));
    const update = vi
      .spyOn(server.provider, "update")
      .mockRejectedValue(new MailError("network", "offline"));
    await save(user, editor);
    await within(editor).findByRole("alert");
    const groups = async () =>
      (await server.provider.load(undefined)).groups.map((group) => group.name);
    expect(await groups()).not.toContain("Architects");

    // Again, now it works; undo takes the group back too.
    update.mockRestore();
    await save(user, editor);
    await toastText("Saved Jonas Gruber");
    expect(await groups()).toContain("Architects");
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect(await groups()).not.toContain("Architects");
    });
  });

  it("keeps a group whose colour couldn't be set, with an undo", async () => {
    const { user, services } = renderApp({ hash: CONTACTS, workAccount: true });
    const server = serverOf(services, 1);
    server.provider.failColors = true;
    const section = await within(sidebar()).findByRole("region", {
      name: "demo@work.example",
    });
    await user.click(
      await within(section).findByRole("button", { name: /New group/ }),
    );
    const editor = await dialog(/New group/);
    await user.type(within(editor).getByLabelText("Name"), "Neighbours");
    await user.click(within(editor).getAllByRole("radio").at(-1)!);
    await user.click(
      within(editor).getByRole("button", { name: /Save|Create|Add/ }),
    );
    await toastText(
      /^Created the group Neighbours, but it couldn’t get its colour:/,
    );
    const groups = async () =>
      (await server.provider.load(undefined)).groups.map((group) => group.name);
    expect(await groups()).toContain("Neighbours");
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect(await groups()).not.toContain("Neighbours");
    });
  });
});

describe("importing contacts", () => {
  const upload = (user: User, content: BlobPart) =>
    user.upload(
      document.querySelector<HTMLInputElement>(
        'input[type="file"][accept*=".vcf"]',
      )!,
      new File([content], "people.vcf", { type: "text/vcard" }),
    );
  const card = (...lines: string[]) =>
    ["BEGIN:VCARD", "VERSION:2.1", ...lines, "END:VCARD", ""].join("\r\n");

  it("reads a file in an old character set", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    await row(/Anna Berger/);
    await upload(
      user,
      Uint8Array.from(card("N;CHARSET=Windows-1252:Müller;Jörg"), (char) =>
        char.charCodeAt(0),
      ),
    );
    const preview = await dialog("Import contacts");
    await user.click(within(preview).getByRole("button", { name: "Import 1" }));
    await toastText("Imported 1 contact");
    expect((await serverOf(services).named("Jörg Müller")).name).toMatchObject({
      given: "Jörg",
      family: "Müller",
    });
  });

  it("says that it was stopped, keeps what's there, and offers its undo", async () => {
    const { user, services } = renderApp({ hash: CONTACTS });
    const server = serverOf(services);
    await row(/Anna Berger/);
    // Like a provider that finishes what's under way when it's stopped.
    const createMany = server.provider.createMany.bind(server.provider);
    vi.spyOn(server.provider, "createMany").mockImplementation(
      async (book, contacts, options) => {
        const [done] = await createMany(book, contacts.slice(0, 1));
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener("abort", () => {
            setTimeout(resolve, 50);
          });
        });
        return done ? [done] : [];
      },
    );
    await upload(user, card("N:One;Zoe") + card("N:Two;Zoe"));
    const preview = await dialog("Import contacts");
    await user.click(within(preview).getByRole("button", { name: "Import 2" }));
    const cancel = within(preview).getAllByRole("button", { name: "Cancel" });
    await user.click(cancel.at(-1)!);
    expect(within(preview).getByText("Stopping…")).toBeVisible();
    expect(cancel.at(-1)).toBeDisabled();
    await toastText("Import stopped. Imported 1 contact");
    expect(await row(/Zoe One/)).toBeInTheDocument();
    await toastButton(user, /Undo/);
    await waitFor(async () => {
      expect(
        (await server.all()).some((one) => one.displayName === "Zoe One"),
      ).toBe(false);
    });
  });
});

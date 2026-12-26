import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  asContactId,
  displayNameOf,
  fieldsOf,
  sameFields,
  type AddressBookId,
  type Contact,
  type ContactFields,
  type ContactGroup,
  type ContactSnapshot,
  type ContactWrite,
  type CreatedGroup,
  type KeptContact,
  type NewContact,
} from "../core/contacts";
import { asMailError, isMailError, MailError } from "../core/errors";
import { ensureContacts, whileBusy, type ContactSource } from "./contacts";
import { queryKeys } from "./keys";
import { pauseReloads } from "./reloads";

/** A change that was made, with what takes it back. */
export interface AppliedContactChange<T> {
  readonly result: T;
  /** Takes the change back (optimistically too). Rejects with a {@link MailError}. */
  readonly undo: () => Promise<void>;
}

/** Contacts that were deleted, perhaps not all of them. */
export interface AppliedRemoval extends AppliedContactChange<undefined> {
  /** The ones that are still there, and why. */
  readonly failed: readonly KeptContact[];
}

/** Contacts that were merged; the change's result is the merged one. */
export interface AppliedMerge extends AppliedContactChange<Contact> {
  /** Others that couldn't be deleted (the merged contact has their data too). */
  readonly failed: readonly KeptContact[];
  /** Why another contact's picture couldn't be taken over. */
  readonly photoError?: MailError;
}

/** What undoing a deletion reports. */
export interface RemovalOptions {
  /** Contacts are back, but this many without their picture. */
  readonly onPhotosLost?: (count: number) => void;
}

/** Changes to contacts: optimistic, rolled back when the provider refuses. */
export interface ContactWrites {
  /** The contact as it's known now (undefined: it's gone). */
  readonly latest: (
    source: ContactSource,
    contact: Contact,
  ) => Contact | undefined;
  /** Loads what changed at the provider meanwhile (into {@link latest}). */
  readonly reload: (source: ContactSource) => Promise<void>;
  readonly create: (
    source: ContactSource,
    book: AddressBookId,
    contact: NewContact,
  ) => Promise<
    AppliedContactChange<Contact> & {
      /** Why its picture isn't there, although the contact is. */
      readonly photoError?: MailError;
    }
  >;
  /** Creates many at once (an import); rejects when nothing could be tried. */
  readonly createMany: (
    source: ContactSource,
    book: AddressBookId,
    contacts: readonly NewContact[],
    options?: {
      readonly onProgress?: (done: number) => void;
      /** Stops after what's under way: fewer are created then. */
      readonly signal?: AbortSignal;
    },
  ) => Promise<{
    readonly created: readonly Contact[];
    readonly failed: number;
    /** The first failure. */
    readonly error?: MailError;
    /** How many of the created ones are without their picture. */
    readonly photosLost: number;
    readonly undo: () => Promise<void>;
  }>;
  readonly update: (
    source: ContactSource,
    contact: Contact,
    fields: ContactFields,
  ) => Promise<AppliedContactChange<Contact>>;
  /** Deletes contacts; rejects only when none could be. */
  readonly remove: (
    source: ContactSource,
    contacts: readonly Contact[],
    options?: RemovalOptions,
  ) => Promise<AppliedRemoval>;
  /** Adds one of Google's "Other contacts" to the contacts. */
  readonly addOther: (
    source: ContactSource,
    contact: Contact,
  ) => Promise<AppliedContactChange<Contact>>;
  /**
   * Merges `others` into `keep` with `fields` (see `mergeFields`): `keep`
   * gets them, and what action0 doesn't show; then the others are deleted.
   * Rejects when the merged contact couldn't be written (nothing is deleted
   * then); once it is, it stays, even if others can't be deleted.
   */
  readonly merge: (
    source: ContactSource,
    keep: Contact,
    others: readonly Contact[],
    fields: ContactFields,
    options?: RemovalOptions,
  ) => Promise<AppliedMerge>;
  /** Creates a group for a change that needs it (see {@link dropUnused}). */
  readonly createGroup: (
    source: ContactSource,
    name: string,
  ) => Promise<CreatedGroup>;
  /**
   * Deletes the groups made for a change that failed or was undone, unless
   * a contact is in them by now. Never rejects: an empty group does no harm.
   */
  readonly dropUnused: (
    source: ContactSource,
    groups: readonly CreatedGroup[],
  ) => Promise<void>;
  /** Creates a group on its own ("New group"), undoably. */
  readonly addGroup: (
    source: ContactSource,
    name: string,
    colorId?: string,
  ) => Promise<
    AppliedContactChange<ContactGroup> & {
      /** Why it doesn't have the colour, although it's there. */
      readonly colorError?: MailError;
    }
  >;
  readonly renameGroup: (
    source: ContactSource,
    group: ContactGroup,
    name: string,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<AppliedContactChange<ContactGroup>>;
  readonly setGroupColor: (
    source: ContactSource,
    group: ContactGroup,
    colorId: string,
  ) => Promise<AppliedContactChange<ContactGroup>>;
  /** Deletes a group; its contacts stay. */
  readonly deleteGroup: (
    source: ContactSource,
    group: ContactGroup,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<AppliedContactChange<undefined>>;
  /** Sets a contact's picture, or removes it (`null`). */
  readonly setPhoto: (
    source: ContactSource,
    contact: Contact,
    photo: Blob | null,
  ) => Promise<AppliedContactChange<Contact>>;
}

/** The writes, bound to the query client. */
export function useContactWrites(): ContactWrites {
  const queryClient = useQueryClient();
  return useMemo(() => createContactWrites(queryClient), [queryClient]);
}

/**
 * Undoes steps one after the other. When one fails, calling it again goes on
 * with that one.
 */
export function inOrder(
  undos: readonly (() => Promise<void>)[],
): () => Promise<void> {
  let next = 0;
  return async () => {
    for (let undo = undos[next]; undo; undo = undos[++next]) await undo();
  };
}

let pendingIds = 0;

/** See {@link ContactWrites}. */
export function createContactWrites(queryClient: QueryClient): ContactWrites {
  const keyOf = (source: ContactSource) => queryKeys.contacts(source.key);

  /** Changes the cached snapshot of a source (if it's cached). */
  const patch = (
    source: ContactSource,
    change: (snapshot: ContactSnapshot) => ContactSnapshot,
  ) => {
    queryClient.setQueryData<ContactSnapshot>(keyOf(source), (snapshot) =>
      snapshot ? change(snapshot) : snapshot,
    );
  };

  /**
   * Runs a provider call with the cache already showing its outcome
   * (`optimistic`), putting the cache back if it fails.
   */
  const run = async <T>(
    source: ContactSource,
    optimistic: (snapshot: ContactSnapshot) => ContactSnapshot,
    call: () => Promise<T>,
    settled: (result: T) => (snapshot: ContactSnapshot) => ContactSnapshot,
  ): Promise<T> => {
    let resume: (() => void) | undefined;
    return whileBusy(queryClient, source.key, async () => {
      resume = await pauseReloads(queryClient, keyOf(source));
      const before = queryClient.getQueryData<ContactSnapshot>(keyOf(source));
      patch(source, optimistic);
      try {
        const result = await call();
        patch(source, settled(result));
        return result;
      } catch (error) {
        if (before) queryClient.setQueryData(keyOf(source), before);
        throw error;
      }
    })
      .finally(() => {
        // Only now: while the source is busy, a reload gives back the cache.
        resume?.();
      })
      .catch((error: unknown) => {
        // Changed or deleted elsewhere: show it as it is.
        if (
          isMailError(error) &&
          (error.reason === "contactChanged" || error.reason === "contactGone")
        )
          refresh(source);
        throw error;
      });
  };

  const withContacts =
    (change: (contacts: readonly Contact[]) => readonly Contact[]) =>
    (snapshot: ContactSnapshot): ContactSnapshot => ({
      ...snapshot,
      contacts: change(snapshot.contacts),
    });
  const without = (ids: ReadonlySet<string>) =>
    withContacts((contacts) =>
      contacts.filter((contact) => !ids.has(contact.id)),
    );
  /** Puts these contacts in (replacing ones with the same id, or `replacing`). */
  const putting = (added: readonly Contact[], replacing?: string) =>
    withContacts((contacts) => {
      const ids = new Set(added.map((contact) => contact.id as string));
      return [
        ...contacts.filter(
          (contact) => !ids.has(contact.id) && contact.id !== replacing,
        ),
        ...added,
      ];
    });
  const replacing = (contact: Contact) =>
    withContacts((contacts) =>
      contacts.map((candidate) =>
        candidate.id === contact.id ? contact : candidate,
      ),
    );
  const withFields = (contact: Contact, fields: ContactFields): Contact => {
    const { birthday: _birthday, ...rest } = contact;
    return {
      ...rest,
      ...fields,
      displayName: displayNameOf(fields),
    };
  };

  /** The groups with `group` in place of the one with `id` (also in the contacts). */
  const regrouping =
    (id: string, group: ContactGroup) =>
    (snapshot: ContactSnapshot): ContactSnapshot => ({
      ...snapshot,
      groups: snapshot.groups.map((candidate) =>
        candidate.id === id ? group : candidate,
      ),
      contacts:
        id === group.id
          ? snapshot.contacts
          : snapshot.contacts.map((contact) =>
              contact.groupIds.includes(group.id) ||
              !contact.groupIds.some((other) => other === id)
                ? contact
                : {
                    ...contact,
                    groupIds: contact.groupIds.map((other) =>
                      other === id ? group.id : other,
                    ),
                  },
            ),
    });
  const ungrouping =
    (id: string) =>
    (snapshot: ContactSnapshot): ContactSnapshot => ({
      ...snapshot,
      groups: snapshot.groups.filter((group) => group.id !== id),
    });
  const grouping =
    (group: ContactGroup) =>
    (snapshot: ContactSnapshot): ContactSnapshot => ({
      ...snapshot,
      groups: [
        ...snapshot.groups.filter((candidate) => candidate.id !== group.id),
        group,
      ],
    });
  /**
   * Group changes touch contacts on the server (memberships, vCards):
   * load the changes once done, so their new versions are known.
   */
  const refresh = (source: ContactSource) => {
    void queryClient.invalidateQueries({ queryKey: keyOf(source) });
  };
  /** A picture the provider is asked for changed: ask again. */
  const showPhoto = (source: ContactSource, contact: Contact) => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.contactPhoto(source.key, contact.id),
    });
  };
  const withPhoto = (contact: Contact, photo: Blob | null): Contact => {
    const { photo: _photo, ...rest } = contact;
    return photo && typeof URL.createObjectURL === "function"
      ? { ...rest, photo: { kind: "url", url: URL.createObjectURL(photo) } }
      : rest;
  };

  const remove: ContactWrites["remove"] = async (
    source,
    contacts,
    { onPhotosLost } = {},
  ) => {
    const ids = new Set(contacts.map((contact) => contact.id as string));
    const removal = await run(
      source,
      without(ids),
      () => source.provider.remove(contacts),
      ({ failed }) =>
        (snapshot) =>
          putting(failed.map(({ contact }) => contact))(without(ids)(snapshot)),
    ).catch((error: unknown) => {
      // Perhaps they're gone although no answer came.
      refresh(source);
      throw error;
    });
    // They may have been changed elsewhere: show them as they are.
    if (removal.failed.length > 0) refresh(source);
    return {
      result: undefined,
      failed: removal.failed,
      undo: async () => {
        const { photosLost } = await run(
          source,
          (snapshot) => snapshot,
          () => removal.undo(),
          (restored) => putting(restored.contacts),
        ).catch((error: unknown) => {
          // Some may be back: show those.
          refresh(source);
          throw error;
        });
        if (photosLost > 0) onPhotosLost?.(photosLost);
      },
    };
  };

  const latest: ContactWrites["latest"] = (source, contact) => {
    const snapshot = queryClient.getQueryData<ContactSnapshot>(keyOf(source));
    return snapshot
      ? snapshot.contacts.find((candidate) => candidate.id === contact.id)
      : contact;
  };

  const update: ContactWrites["update"] = async (source, contact, fields) => {
    const write = await run(
      source,
      replacing(withFields(contact, fields)),
      () => source.provider.update(contact, fields),
      (done) => replacing(done.contact),
    );
    return {
      result: write.contact,
      undo: async () => {
        const now = latest(source, write.contact) ?? write.contact;
        // Something else (its picture) changed since: another version of
        // the contact, but the fields can still go back.
        const moved =
          now.version !== write.contact.version &&
          sameFields(fieldsOf(now), fieldsOf(write.contact));
        await run(
          source,
          replacing(withFields(now, fieldsOf(contact))),
          async () =>
            moved
              ? (await source.provider.update(now, fieldsOf(contact))).contact
              : write.undo(),
          (restored) => (restored ? replacing(restored) : (s) => s),
        );
      },
    };
  };

  const dropUnused: ContactWrites["dropUnused"] = async (source, groups) => {
    for (const group of groups) {
      if (group.existed) continue;
      const used = queryClient
        .getQueryData<ContactSnapshot>(keyOf(source))
        ?.contacts.some((contact) => contact.groupIds.includes(group.id));
      if (used) continue;
      try {
        // vCard categories are only on cards: without one there's nothing.
        if (source.provider.capabilities.emptyGroups)
          await source.provider.deleteGroup(group);
        patch(source, ungrouping(group.id));
      } catch {
        // It stays, empty.
      }
    }
  };

  return {
    latest,
    reload: async (source) => {
      await ensureContacts(queryClient, source, 0);
    },
    dropUnused,
    create: async (source, book, contact) => {
      const pending: Contact = {
        ...contact.fields,
        id: asContactId(`pending:${String(++pendingIds)}`),
        addressBookId: book,
        displayName: displayNameOf(contact.fields),
      };
      const write = await run(
        source,
        putting([pending]),
        () => source.provider.create(book, contact),
        (done) => putting([done.contact], pending.id),
      );
      return {
        result: write.contact,
        ...(write.photoError ? { photoError: write.photoError } : {}),
        undo: async () => {
          const ids = new Set<string>([write.contact.id]);
          await run(
            source,
            without(ids),
            () => write.undo(),
            () => without(ids),
          );
        },
      };
    },
    createMany: async (source, book, contacts, options) => {
      const results = await run(
        source,
        (snapshot) => snapshot,
        () => source.provider.createMany(book, contacts, options),
        (done) =>
          putting(
            done.flatMap((result) =>
              result instanceof MailError ? [] : [result.contact],
            ),
          ),
      );
      const written = results.filter(
        (result): result is ContactWrite => !(result instanceof MailError),
      );
      const created = written.map((write) => write.contact);
      const error = results.find((result) => result instanceof MailError);
      /** The ones an undo still has to delete. */
      let left = created;
      return {
        created,
        failed: results.length - created.length,
        ...(error ? { error } : {}),
        photosLost: written.filter((write) => write.photoError).length,
        undo: async () => {
          if (left.length === 0) return;
          const { failed } = await remove(source, left);
          left = failed.map(({ contact }) => contact);
          if (failed[0]) throw failed[0].error;
        },
      };
    },
    update,
    remove,
    addOther: async (source, contact) => {
      const addOther = source.provider.addOther?.bind(source.provider);
      if (!addOther) throw new Error("This source has no Other contacts.");
      const withoutOther = (snapshot: ContactSnapshot): ContactSnapshot => ({
        ...snapshot,
        other: (snapshot.other ?? []).filter(({ id }) => id !== contact.id),
      });
      const write = await run(
        source,
        withoutOther,
        () => addOther(contact),
        (done) => (snapshot) => putting([done.contact])(withoutOther(snapshot)),
      );
      return {
        result: write.contact,
        undo: async () => {
          const ids = new Set<string>([write.contact.id]);
          await run(
            source,
            without(ids),
            () => write.undo(),
            () => (snapshot) => ({
              ...without(ids)(snapshot),
              other: [...(snapshot.other ?? []), contact],
            }),
          );
        },
      };
    },
    merge: async (source, keep, others, fields, options) => {
      const write = await run(
        source,
        replacing(withFields(keep, fields)),
        () => source.provider.mergeInto(keep, others, fields),
        (done) => replacing(done.contact),
      );
      // It may have another's now.
      showPhoto(source, keep);
      const undoWrite = async () => {
        await run(
          source,
          replacing(withFields(write.contact, fieldsOf(keep))),
          () => write.undo(),
          (restored) => (restored ? replacing(restored) : (s) => s),
        );
        showPhoto(source, keep);
      };
      const done = {
        result: write.contact,
        ...(write.photoError ? { photoError: write.photoError } : {}),
      };
      try {
        const removed = await remove(source, others, options);
        return {
          ...done,
          failed: removed.failed,
          undo: inOrder([removed.undo, undoWrite]),
        };
      } catch (cause) {
        // The merged contact stays: it has everything, whatever is gone.
        const error = asMailError(cause);
        return {
          ...done,
          failed: others.map((contact) => ({ contact, error })),
          undo: undoWrite,
        };
      }
    },
    addGroup: async (source, name, colorId) => {
      const { existed, ...created } = await run(
        source,
        (snapshot) => snapshot,
        () => source.provider.createGroup(name),
        ({ existed: _existed, ...group }) => grouping(group),
      );
      const setColor = source.provider.setGroupColor?.bind(source.provider);
      let added: ContactGroup = created;
      let uncolor: (() => Promise<void>) | undefined;
      let colorError: MailError | undefined;
      if (colorId !== undefined && colorId !== created.colorId && setColor)
        try {
          const write = await run(
            source,
            (snapshot) => snapshot,
            () => setColor(created, colorId),
            (done) => regrouping(created.id, done.group),
          );
          added = write.group;
          uncolor = async () => {
            await run(
              source,
              regrouping(created.id, created),
              () => write.undo(),
              (restored) => regrouping(created.id, restored ?? created),
            );
          };
        } catch (error) {
          // The group is there: only its colour is another one.
          colorError = asMailError(error);
        }
      return {
        result: added,
        ...(colorError ? { colorError } : {}),
        undo: async () => {
          // One that was there before only gets its colour back.
          if (existed) await uncolor?.();
          else
            await run(
              source,
              ungrouping(added.id),
              () => source.provider.deleteGroup(added),
              () => ungrouping(added.id),
            );
        },
      };
    },
    renameGroup: async (source, group, name, onProgress) => {
      const rename = source.provider.renameGroup?.bind(source.provider);
      if (!rename) throw new Error("This source can't rename groups.");
      const write = await run(
        source,
        regrouping(group.id, { ...group, name }),
        () => rename(group, name, onProgress ? { onProgress } : {}),
        (done) => regrouping(group.id, done.group),
      );
      refresh(source);
      return {
        result: write.group,
        undo: async () => {
          await run(
            source,
            regrouping(write.group.id, group),
            () => write.undo(),
            (restored) => regrouping(write.group.id, restored ?? group),
          );
          refresh(source);
        },
      };
    },
    setGroupColor: async (source, group, colorId) => {
      const setColor = source.provider.setGroupColor?.bind(source.provider);
      if (!setColor) throw new Error("This source has no group colours.");
      const color = source.provider.capabilities.groupColors?.find(
        (candidate) => candidate.id === colorId,
      );
      const write = await run(
        source,
        regrouping(group.id, {
          ...group,
          colorId,
          ...(color ? { color: color.color } : {}),
        }),
        () => setColor(group, colorId),
        (done) => regrouping(group.id, done.group),
      );
      return {
        result: write.group,
        undo: async () => {
          await run(
            source,
            regrouping(group.id, group),
            () => write.undo(),
            (restored) => regrouping(group.id, restored ?? group),
          );
        },
      };
    },
    deleteGroup: async (source, group, onProgress) => {
      const removal = await run(
        source,
        ungrouping(group.id),
        () =>
          source.provider.deleteGroup(group, onProgress ? { onProgress } : {}),
        () => ungrouping(group.id),
      );
      refresh(source);
      return {
        result: undefined,
        undo: async () => {
          await run(
            source,
            (snapshot) => snapshot,
            () => removal.undo(),
            (restored) => grouping(restored),
          );
          refresh(source);
        },
      };
    },
    setPhoto: async (source, contact, photo) => {
      const write = await run(
        source,
        replacing(withPhoto(contact, photo)),
        () => source.provider.setPhoto(contact, photo),
        (done) => replacing(done.contact),
      );
      showPhoto(source, contact);
      return {
        result: write.contact,
        undo: async () => {
          await run(
            source,
            replacing(contact),
            () => write.undo(),
            (restored) => (restored ? replacing(restored) : (s) => s),
          );
          showPhoto(source, contact);
        },
      };
    },
    createGroup: async (source, name) =>
      run(
        source,
        (snapshot) => snapshot,
        () => source.provider.createGroup(name),
        ({ existed: _existed, ...group }) => grouping(group),
      ),
  };
}

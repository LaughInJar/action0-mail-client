import type { QueryClient } from "@tanstack/react-query";
import {
  fieldsOf,
  fitTo,
  mergeFields,
  phoneKey,
  sameFields,
  type AddressBookId,
  type Contact,
  type ContactFields,
  type ContactGroupId,
  type ContactSnapshot,
  type CreatedGroup,
  type NewContact,
  type ParsedCard,
} from "../core/contacts";
import {
  createContactWrites,
  inOrder,
  type ContactWrites,
} from "./contactEdits";
import { whileBusy, type ContactSource } from "./contacts";
import { queryKeys } from "./keys";

/** What happens to a card whose contact is already in the address book. */
export type ImportExisting = "skip" | "merge" | "new";

/** What importing a file into an address book would do. */
export interface ImportPreview {
  /** For each card, the contact already there with the same address or phone. */
  readonly existing: readonly (Contact | undefined)[];
  /** How many of the cards imported hold something the address book can't store. */
  readonly lossy: number;
}

/** Whether the source stores the cards themselves (CardDAV), so nothing gets lost. */
export const keepsCards = (source: ContactSource) =>
  source.provider.rawCard !== undefined;

/** Looks at the cards against what's in the address book. */
export function previewImport(
  source: ContactSource,
  snapshot: ContactSnapshot | undefined,
  book: AddressBookId,
  cards: readonly ParsedCard[],
  mode: ImportExisting,
): ImportPreview {
  const inBook = (snapshot?.contacts ?? []).filter(
    (contact) => contact.addressBookId === book,
  );
  const byEmail = new Map<string, Contact>();
  const byPhone = new Map<string, Contact>();
  for (const contact of inBook) {
    for (const email of contact.emails)
      byEmail.set(email.value.trim().toLowerCase(), contact);
    for (const phone of contact.phones) {
      const key = phoneKey(phone.value);
      if (key) byPhone.set(key, contact);
    }
  }
  const existing = cards.map(
    (card) =>
      card.fields.emails
        .map((email) => byEmail.get(email.value.trim().toLowerCase()))
        .find(Boolean) ??
      card.fields.phones
        .map((phone) => {
          const key = phoneKey(phone.value);
          return key ? byPhone.get(key) : undefined;
        })
        .find(Boolean),
  );
  const loses = (card: ParsedCard, match: Contact | undefined) => {
    if (match && mode === "skip") return false;
    const fields =
      match && mode === "merge"
        ? mergeFields(fieldsOf(match), [card.fields])
        : card.fields;
    return (
      card.more ||
      fitTo(source.provider.capabilities, fields).leftOut.length > 0
    );
  };
  return {
    existing,
    lossy: keepsCards(source)
      ? 0
      : cards.filter((card, index) => loses(card, existing[index])).length,
  };
}

/** How an import went, and how to take it back. */
export interface ImportResult {
  readonly created: number;
  readonly merged: number;
  readonly skipped: number;
  readonly failed: number;
  /** The first failure, to say why. */
  readonly error?: unknown;
  /** How many were created without their picture, which couldn't be stored. */
  readonly photosLost: number;
  /** It was stopped before all cards were through. */
  readonly stopped: boolean;
  /**
   * Takes back what was done, the last first: deletes what was created
   * (also groups), and puts merged contacts back as they were. Called again
   * after a failure, it goes on where it stopped.
   */
  readonly undo: () => Promise<void>;
}

export interface ImportOptions {
  readonly source: ContactSource;
  readonly book: AddressBookId;
  readonly cards: readonly ParsedCard[];
  readonly existing: ImportPreview["existing"];
  readonly mode: ImportExisting;
  readonly onProgress?: (done: number) => void;
  readonly signal?: AbortSignal;
}

/** How many contacts are created per call. */
const CHUNK = 100;

/**
 * Imports the cards into an address book: new ones are created, ones that
 * exist there are skipped, merged into the existing contact (which only
 * gains values; several cards of one contact at once) or created anyway.
 * Groups are matched by name, and created when a card that is imported
 * needs one. When `signal` aborts, what is under way is finished and
 * everything done so far is kept (with its undo).
 */
export function runImport(
  queryClient: QueryClient,
  options: ImportOptions,
): Promise<ImportResult> {
  // No reloads between the steps: they'd only bring what's known already.
  return whileBusy(queryClient, options.source.key, () =>
    importCards(queryClient, options),
  );
}

async function importCards(
  queryClient: QueryClient,
  options: ImportOptions,
): Promise<ImportResult> {
  const { source, book, cards, existing, mode, signal } = options;
  const { provider } = source;
  const lossless = keepsCards(source);
  const writes = createContactWrites(queryClient);

  const toCreate: ParsedCard[] = [];
  /** The cards to merge, by the contact they belong to. */
  const toMerge = new Map<Contact, ParsedCard[]>();
  let skipped = 0;
  for (const [index, card] of cards.entries()) {
    const match = existing[index];
    if (match && mode === "skip") skipped++;
    else if (match && mode === "merge")
      toMerge.set(match, [...(toMerge.get(match) ?? []), card]);
    else toCreate.push(card);
  }

  let done = skipped;
  const progress = (count: number) => {
    done += count;
    options.onProgress?.(done);
  };
  const groups = groupsOf(queryClient, writes, source);
  const fieldsOfCard = async (card: ParsedCard): Promise<ContactFields> =>
    fitTo(provider.capabilities, {
      ...card.fields,
      groupIds: await groups.idsOf(card),
    }).fields;

  const undos: (() => Promise<void>)[] = [];
  let created = 0;
  let merged = 0;
  let failed = 0;
  let photosLost = 0;
  let error: unknown;
  const fail = (count: number, cause: unknown) => {
    failed += count;
    error ??= cause;
  };

  for (const [match, its] of toMerge) {
    if (signal?.aborted) break;
    try {
      let fields = fieldsOf(match);
      let gaining = 0;
      for (const card of its) {
        const next = fitTo(
          provider.capabilities,
          mergeFields(fields, [await fieldsOfCard(card)]),
        ).fields;
        if (!sameFields(next, fields)) gaining++;
        fields = next;
      }
      if (gaining > 0)
        undos.push((await writes.update(source, match, fields)).undo);
      merged += gaining;
      skipped += its.length - gaining;
    } catch (cause) {
      fail(its.length, cause);
    }
    progress(its.length);
  }

  for (let at = 0; at < toCreate.length && !signal?.aborted; at += CHUNK) {
    const chunk = toCreate.slice(at, at + CHUNK);
    const contacts: NewContact[] = [];
    for (const card of chunk)
      try {
        contacts.push({
          fields: await fieldsOfCard(card),
          ...(card.photo ? { photo: card.photo } : {}),
          ...(lossless ? { card: card.card } : {}),
        });
      } catch (cause) {
        fail(1, cause);
        done++;
      }
    if (contacts.length === 0) {
      progress(0);
      continue;
    }
    const before = done;
    try {
      const change = await writes.createMany(source, book, contacts, {
        onProgress: (count) => {
          options.onProgress?.(before + count);
        },
        ...(signal ? { signal } : {}),
      });
      if (change.created.length > 0) undos.push(change.undo);
      created += change.created.length;
      photosLost += change.photosLost;
      if (change.failed > 0) fail(change.failed, change.error);
      progress(change.created.length + change.failed);
    } catch (cause) {
      fail(contacts.length, cause);
      progress(contacts.length);
    }
  }

  // Made for cards that failed then.
  await writes.dropUnused(source, groups.made);
  return {
    created,
    merged,
    skipped,
    failed,
    photosLost,
    stopped: done < cards.length,
    ...(error === undefined ? {} : { error }),
    undo: inOrder([
      ...undos.reverse(),
      () => writes.dropUnused(source, groups.made),
    ]),
  };
}

/** Finds the groups cards name (by name), creating the ones that don't exist. */
function groupsOf(
  queryClient: QueryClient,
  writes: ContactWrites,
  source: ContactSource,
) {
  const snapshot = queryClient.getQueryData<ContactSnapshot>(
    queryKeys.contacts(source.key),
  );
  const known = new Map<string, ContactGroupId>(
    (snapshot?.groups ?? []).map((group) => [
      group.name.trim().toLowerCase(),
      group.id,
    ]),
  );
  const made: CreatedGroup[] = [];
  /** Names the provider refused, not tried again for every card. */
  const refused = new Map<string, unknown>();
  return {
    /** The groups created so far. */
    made,
    idsOf: async (card: ParsedCard): Promise<ContactGroupId[]> => {
      const ids: ContactGroupId[] = [];
      for (const name of card.groups) {
        const folded = name.trim().toLowerCase();
        if (!folded) continue;
        let id = known.get(folded);
        if (id === undefined && source.provider.capabilities.groups) {
          if (refused.has(folded)) throw refused.get(folded);
          const group = await writes
            .createGroup(source, name.trim())
            .catch((error: unknown) => {
              refused.set(folded, error);
              throw error;
            });
          made.push(group);
          known.set(folded, group.id);
          id = group.id;
        }
        if (id !== undefined && !ids.includes(id)) ids.push(id);
      }
      return ids;
    },
  };
}

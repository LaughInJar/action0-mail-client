import { useMemo } from "react";
import {
  displayNameOf,
  fieldsOf,
  fitTo,
  mergeFields,
  nameOf,
  rebaseFields,
  sameFields,
  type AddressBookId,
  type Contact,
  type ContactFields,
  type ContactGroup,
  type ContactGroupId,
  type CreatedGroup,
  type KeptContact,
  type LeftOut,
} from "../../core/contacts";
import { isMailError, type MailError } from "../../core/errors";
import type { ContactSource } from "../../data/contacts";
import { inOrder, useContactWrites } from "../../data/contactEdits";
import { useT } from "../../i18n/context";
import { useUiStore } from "../../state/context";
import { errorMessage } from "../common/errorMessage";
import { showRetryToast } from "../common/retryToast";
import { useAsk } from "../common/useAsk";
import { fieldName, fieldText, leftOutText } from "./format";

/** What the contacts do, each change with an undo toast. */
export interface ContactActions {
  /**
   * Makes sure the source's contacts can be changed, asking for the
   * permission first (Google without it; call it from a click). False
   * when it can't (declined, or not allowed at all); says why.
   */
  readonly ensureWritable: (source: ContactSource) => Promise<boolean>;
  /**
   * Saves a new contact into `book`, or the changes to `contact` (as it was
   * when editing began). What was changed elsewhere meanwhile stays; where
   * both changed the same, it asks. A contact deleted meanwhile is created
   * again. Groups named in `newGroups` are created first. Resolves to the
   * saved contact, or undefined when the user goes on editing; rejects with
   * the reason (the editor shows it). A picture that can't be stored
   * doesn't count as a failure: a toast offers to send it again.
   */
  readonly save: (input: {
    readonly source: ContactSource;
    readonly contact?: Contact;
    readonly book: AddressBookId;
    readonly fields: ContactFields;
    readonly newGroups: readonly string[];
    /** A new picture, `null` to remove it; absent: unchanged. */
    readonly photo?: Blob | null;
  }) => Promise<Contact | undefined>;
  /**
   * Deletes contacts of one source (undo brings them back). False when none
   * could be; ones that are left are named in the toast.
   */
  readonly remove: (
    source: ContactSource,
    contacts: readonly Contact[],
  ) => Promise<boolean>;
  /** Adds one of the "Other contacts" to the contacts. */
  readonly addOther: (
    source: ContactSource,
    contact: Contact,
  ) => Promise<Contact | undefined>;
  /**
   * Merges contacts of one source into the most complete one (the first).
   * Asks first when the source has no room for everything (unless that was
   * `shown` already). Resolves to the merged one, or undefined if it failed
   * (said in a toast) or was cancelled.
   */
  readonly merge: (
    source: ContactSource,
    contacts: readonly Contact[],
    options?: { readonly shown?: boolean },
  ) => Promise<Contact | undefined>;
  /** Merges several sets of duplicates, as one undoable change. */
  readonly mergeAll: (
    source: ContactSource,
    sets: readonly (readonly Contact[])[],
  ) => Promise<void>;
  /** Creates a group on its own; resolves to it (rejects with the reason). */
  readonly addGroup: (
    source: ContactSource,
    name: string,
    colorId?: string,
  ) => Promise<ContactGroup>;
  /** Renames a group and/or gives it another colour; rejects with the reason. */
  readonly changeGroup: (
    source: ContactSource,
    group: ContactGroup,
    change: { readonly name?: string; readonly colorId?: string },
    onProgress?: (done: number, total: number) => void,
  ) => Promise<ContactGroup>;
  /** Deletes a group (its contacts stay); says how it went. */
  readonly deleteGroup: (
    source: ContactSource,
    group: ContactGroup,
  ) => Promise<boolean>;
}

/** See {@link ContactActions}. */
export function useContactActions(): ContactActions {
  const writes = useContactWrites();
  const store = useUiStore();
  const t = useT();
  const ask = useAsk();
  return useMemo<ContactActions>(() => {
    const c = t.contacts;
    const toast = (message: string, tone: "info" | "error" = "error") => {
      store.getState().showToast({ message, tone });
    };
    const undoable = (
      message: string,
      undo: () => Promise<void>,
      tone: "info" | "error" = "info",
    ) => {
      store.getState().showToast({ message, tone, revert: reverting(undo) });
    };
    const reverting = (undo: () => Promise<void>) => () => {
      undo().catch((error: unknown) => {
        toast(`${t.actions.couldntUndo}: ${errorMessage(error, t)}`);
      });
    };
    /**
     * Undoing a deletion: contacts would be lost if it failed, so it can be
     * tried again (it goes on where it stopped).
     */
    const bringingBack = (undo: () => Promise<void>) => () => {
      undo().catch((error: unknown) => {
        showRetryToast(store, t, error, {
          message: (why) => `${t.actions.couldntUndo}: ${why}`,
          label: t.common.tryAgain,
          retry: async () => {
            await undo();
            toast(c.restored, "info");
          },
        });
      });
    };
    const onPhotosLost = (count: number) => {
      toast(c.photosLost(count));
    };

    /** Asks before values the source has no room for are left out. */
    const confirmed = async (
      leftOut: readonly LeftOut[],
      go: string,
      cancel?: string,
    ) =>
      leftOut.length === 0 ||
      (await ask({
        title: c.leavesOutTitle,
        message: c.leavesOut(leftOutText(leftOut, t)),
        options: [{ value: "go", label: go, tone: "primary" }],
        ...(cancel ? { cancelLabel: cancel } : {}),
      })) !== null;

    /**
     * Writes what `mine` changes of `base` onto the contact as it is now.
     * Resolves to the change (none needed: just the contact), "gone", or
     * "editing" when the user would rather go on.
     */
    const writeChanges = async (
      source: ContactSource,
      base: Contact,
      mine: ContactFields,
    ): Promise<
      | { readonly result: Contact; readonly undo?: () => Promise<void> }
      | "gone"
      | "editing"
    > => {
      for (let attempt = 1; ; attempt++) {
        const now = writes.latest(source, base);
        if (!now) return "gone";
        const theirs = fieldsOf(now);
        const rebased = rebaseFields(fieldsOf(base), mine, theirs);
        let { fields } = rebased;
        if (rebased.conflicts.length > 0) {
          const answer = await ask({
            title: c.changedTitle,
            message: c.changedMessage(
              rebased.conflicts
                .map((field) =>
                  c.changedValue(
                    fieldName(field, t),
                    fieldText(mine, field, t),
                    fieldText(theirs, field, t),
                  ),
                )
                .join(" "),
            ),
            options: [
              { value: "mine", label: c.keepMine, tone: "primary" },
              { value: "theirs", label: c.keepTheirs },
            ],
            cancelLabel: c.keepEditing,
          });
          if (answer === null) return "editing";
          if (answer === "theirs")
            fields = rebaseFields(
              fieldsOf(base),
              mine,
              theirs,
              "theirs",
            ).fields;
        }
        const fit = fitTo(source.provider.capabilities, fields);
        // The editor says what of its own doesn't fit; joined, more may not.
        const joined = !sameFields(fields, mine) && fit.leftOut.length > 0;
        if (joined && !(await confirmed(fit.leftOut, c.save, c.keepEditing)))
          return "editing";
        if (sameFields(fit.fields, theirs)) return { result: now };
        try {
          return await writes.update(source, now, fit.fields);
        } catch (error) {
          const outdated =
            isMailError(error) &&
            (error.reason === "contactChanged" ||
              error.reason === "contactGone");
          if (!outdated || attempt >= 3) throw error;
          await writes.reload(source);
        }
      }
    };

    /** The contact is saved, but its picture isn't: offers to send it again. */
    const photoFailed = (
      source: ContactSource,
      contact: Contact,
      photo: Blob | null,
      error: unknown,
      undo: () => Promise<void>,
    ) => {
      showRetryToast(store, t, error, {
        message: (why) =>
          photo
            ? c.photoNotSaved(nameOf(contact), why)
            : c.photoNotRemoved(nameOf(contact), why),
        label: photo ? c.resendPhoto : t.common.tryAgain,
        retry: async () => {
          const stored = await writes.setPhoto(
            source,
            writes.latest(source, contact) ?? contact,
            photo,
          );
          undoable(
            photo ? c.photoSaved : c.saved(nameOf(contact)),
            stored.undo,
          );
        },
        revert: reverting(undo),
      });
    };

    const ensureWritable = async (source: ContactSource) => {
      const access = source.provider.access();
      if (access === "granted") return true;
      if (access === "missing") {
        toast(c.readOnlyContacts);
        return false;
      }
      try {
        await source.provider.requestAccess();
        return source.provider.access() === "granted";
      } catch (error) {
        toast(errorMessage(error, t));
        return false;
      }
    };

    /** Merged fields of contacts, as the source can hold them. */
    const merged = (source: ContactSource, contacts: readonly Contact[]) => {
      const [keep, ...others] = contacts;
      if (!keep) throw new Error("Nothing to merge.");
      return {
        keep,
        others,
        ...fitTo(
          source.provider.capabilities,
          mergeFields(fieldsOf(keep), others.map(fieldsOf)),
        ),
      };
    };

    return {
      ensureWritable,

      save: async ({ source, contact, book, fields, newGroups, photo }) => {
        const made: CreatedGroup[] = [];
        const dropMade = () => writes.dropUnused(source, made);
        try {
          const groupIds: ContactGroupId[] = [...fields.groupIds];
          for (const name of newGroups) {
            const group = await writes.createGroup(source, name);
            made.push(group);
            if (!groupIds.includes(group.id)) groupIds.push(group.id);
          }
          const complete = { ...fields, groupIds };
          const written = contact
            ? await writeChanges(source, contact, complete)
            : "gone";
          if (written === "editing") {
            await dropMade();
            return undefined;
          }
          if (written === "gone") {
            const applied = await writes.create(source, book, {
              fields: fitTo(source.provider.capabilities, complete).fields,
              ...(photo ? { photo } : {}),
            });
            const undo = inOrder([applied.undo, dropMade]);
            if (photo && applied.photoError)
              photoFailed(
                source,
                applied.result,
                photo,
                applied.photoError,
                undo,
              );
            else
              undoable(
                c.created(nameOf(applied.result) || displayNameOf(complete)),
                undo,
              );
            return applied.result;
          }
          // The fields, then the picture: one change, one undo.
          const undoFields = async () => {
            await written.undo?.();
            await dropMade();
          };
          if (photo === undefined) {
            undoable(c.saved(nameOf(written.result)), undoFields);
            return written.result;
          }
          try {
            const pictured = await writes.setPhoto(
              source,
              written.result,
              photo,
            );
            undoable(c.saved(nameOf(pictured.result)), async () => {
              // The picture can't always go back: the fields still do.
              const failed = await pictured.undo().then(
                () => null,
                (error: unknown) => error,
              );
              await undoFields();
              if (failed instanceof Error) throw failed;
            });
            return pictured.result;
          } catch (error) {
            photoFailed(source, written.result, photo, error, undoFields);
            return written.result;
          }
        } catch (error) {
          await dropMade();
          throw error;
        }
      },

      remove: async (source, contacts) => {
        try {
          const applied = await writes.remove(source, contacts, {
            onPhotosLost,
          });
          const kept = new Set(applied.failed.map(({ contact }) => contact.id));
          const gone = contacts.filter((contact) => !kept.has(contact.id));
          const message = c.deleted(
            gone.length,
            gone[0] ? nameOf(gone[0]) : "",
          );
          const [failure] = applied.failed;
          store.getState().showToast({
            message: failure
              ? `${message}. ${c.notDeleted(applied.failed.length, errorMessage(failure.error, t))}`
              : message,
            tone: failure ? "error" : "info",
            revert: bringingBack(applied.undo),
          });
          return true;
        } catch (error) {
          toast(c.couldntDelete(errorMessage(error, t)));
          return false;
        }
      },

      addOther: async (source, contact) => {
        try {
          const applied = await writes.addOther(source, contact);
          undoable(c.addedOther(nameOf(applied.result)), applied.undo);
          return applied.result;
        } catch (error) {
          toast(c.couldntSave(errorMessage(error, t)));
          return undefined;
        }
      },

      merge: async (source, contacts, { shown = false } = {}) => {
        try {
          const { keep, others, fields, leftOut } = merged(source, contacts);
          if (!shown && !(await confirmed(leftOut, c.mergeAnyway)))
            return undefined;
          const applied = await writes.merge(source, keep, others, fields, {
            onPhotosLost,
          });
          const notes = [
            ...(applied.photoError
              ? [c.photoNotTaken(errorMessage(applied.photoError, t))]
              : []),
            ...(applied.failed[0]
              ? [
                  c.duplicatesLeft(
                    applied.failed.length,
                    errorMessage(applied.failed[0].error, t),
                  ),
                ]
              : []),
          ];
          store.getState().showToast({
            message: [c.merged(nameOf(applied.result)), ...notes].join(". "),
            tone: notes.length > 0 ? "error" : "info",
            revert: bringingBack(applied.undo),
          });
          return applied.result;
        } catch (error) {
          toast(c.couldntMerge(errorMessage(error, t)));
          return undefined;
        }
      },

      addGroup: async (source, name, colorId) => {
        const applied = await writes.addGroup(source, name, colorId);
        const { name: created } = applied.result;
        if (applied.colorError)
          undoable(
            c.groupWithoutColour(created, errorMessage(applied.colorError, t)),
            applied.undo,
            "error",
          );
        else undoable(c.groupCreated(created), applied.undo);
        return applied.result;
      },

      changeGroup: async (source, group, change, onProgress) => {
        const undos: (() => Promise<void>)[] = [];
        let result = group;
        try {
          if (change.name !== undefined && change.name !== group.name) {
            const renamed = await writes.renameGroup(
              source,
              result,
              change.name,
              onProgress,
            );
            result = renamed.result;
            undos.push(renamed.undo);
          }
          if (
            change.colorId !== undefined &&
            change.colorId !== group.colorId
          ) {
            const colored = await writes.setGroupColor(
              source,
              result,
              change.colorId,
            );
            result = colored.result;
            undos.push(colored.undo);
          }
        } catch (error) {
          for (const undo of undos.reverse())
            await undo().catch(() => undefined);
          throw error;
        }
        if (undos.length > 0)
          undoable(c.groupSaved(result.name), async () => {
            for (const undo of [...undos].reverse()) await undo();
          });
        return result;
      },

      deleteGroup: async (source, group) => {
        try {
          const applied = await writes.deleteGroup(source, group);
          undoable(c.groupDeleted(group.name), applied.undo);
          return true;
        } catch (error) {
          toast(c.couldntDelete(errorMessage(error, t)));
          return false;
        }
      },

      mergeAll: async (source, sets) => {
        const plans = sets.map((contacts) => merged(source, contacts));
        const leftOut = plans.flatMap((plan) => plan.leftOut);
        if (!(await confirmed(leftOut, c.mergeAnyway))) return;
        const undos: (() => Promise<void>)[] = [];
        const failures: unknown[] = [];
        const left: KeptContact[] = [];
        const photoErrors: MailError[] = [];
        for (const { keep, others, fields } of plans)
          try {
            const applied = await writes.merge(source, keep, others, fields, {
              onPhotosLost,
            });
            undos.push(applied.undo);
            left.push(...applied.failed);
            if (applied.photoError) photoErrors.push(applied.photoError);
          } catch (error) {
            failures.push(error);
          }
        const notes = [
          ...(failures.length > 0
            ? [c.setsFailed(failures.length, errorMessage(failures[0], t))]
            : []),
          ...(left[0]
            ? [c.duplicatesLeft(left.length, errorMessage(left[0].error, t))]
            : []),
          ...(photoErrors[0]
            ? [c.photoNotTaken(errorMessage(photoErrors[0], t))]
            : []),
        ];
        store.getState().showToast({
          message: [
            ...(undos.length > 0 ? [c.mergedAll(undos.length)] : []),
            ...notes,
          ].join(". "),
          tone: notes.length > 0 ? "error" : "info",
          ...(undos.length > 0
            ? { revert: bringingBack(inOrder(undos.reverse())) }
            : {}),
        });
      },
    };
  }, [writes, store, t, ask]);
}

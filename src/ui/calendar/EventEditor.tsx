import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  defaultShowAs,
  type EditableEvent,
  type Repeat,
  type ShowAs,
} from "../../core/calendar";
import { localZone } from "../../core/timeZones";
import {
  useCalendarSources,
  useEventColors,
  useFileAccess,
  type SourceStatus,
} from "../../data/calendar";
import {
  useDefaultCalendar,
  useEventForEdit,
  writableCalendars,
  type WritableCalendar,
} from "../../data/eventEdits";
import { useT } from "../../i18n/context";
import { useUi, useUiStore } from "../../state/context";
import type { EventFormValues } from "../../state/eventForm";
import { errorMessage } from "../common/errorMessage";
import { Icon, type IconName } from "../common/Icon";
import { IconButton } from "../common/IconButton";
import { useAsk } from "../common/useAsk";
import { AddressField } from "../composer/AddressField";
import { RichTextEditor } from "../composer/RichTextEditor";
import { parseDay } from "./dates";
import { EventColorField } from "./EventColorField";
import { EventFilesField } from "./EventFilesField";
import {
  carriedColors,
  changesOf,
  discardQuestion,
  draftOf,
  formKeyOf,
  type EditorMode,
  endsBeforeStart,
  newValues,
  valuesOf,
  withStart,
} from "./formValues";
import {
  ALL_DAY_REMINDERS,
  reminderChoices,
  reminderLabel,
  TIMED_REMINDERS,
} from "./reminderLabels";
import { useEventActions } from "./useEventActions";
import { draftFiles, filesProblem, useEventFileDrop } from "./useEventFiles";
import { useReopenEditor } from "./useReopenEditor";

const calendarKey = ({ source, calendar }: WritableCalendar) =>
  `${source.key}|${calendar.id}`;

/**
 * Creates an event or changes one: title, time, repeats, calendar, colour,
 * busy/free, video call, location, guests, description and files. Its values
 * live in the UI store while it's open, so leaving with changes can ask
 * first. Ctrl/⌘+Enter saves, Escape cancels.
 */
export function EventEditor({
  mode,
  statuses,
  onClose,
  onDeleted,
}: {
  mode: EditorMode;
  statuses: readonly SourceStatus[];
  /** Leaves the editor (after saving or cancelling). */
  onClose: () => void;
  /** The event was deleted. */
  onDeleted: () => void;
}) {
  const t = useT();
  const c = t.calendar;
  const calendars = writableCalendars(statuses);
  const fallback = useDefaultCalendar(calendars);
  const loaded = useEventForEdit(
    mode.kind === "edit" ? mode.placed : undefined,
  );
  const key = formKeyOf(mode);
  // What's typed is kept, and measured against the event it started from.
  const kept = useUi((state) =>
    state.eventForm?.key === key ? state.eventForm : undefined,
  );
  const editable = kept?.base ?? loaded.data;
  const headingId = useId();

  const ownKey =
    mode.kind === "edit"
      ? `${mode.placed.source.key}|${mode.placed.calendar.id}`
      : fallback
        ? calendarKey(fallback)
        : "";
  const initial =
    mode.kind === "new"
      ? newValues(
          mode.from,
          mode.to,
          ownKey,
          fallback?.calendar.defaultReminders?.slice(
            0,
            fallback.source.provider.maxReminders,
          ),
        )
      : editable
        ? valuesOf(editable.draft, ownKey)
        : undefined;

  let body: ReactNode;
  if (mode.kind === "new" && !fallback)
    body = <p className="p-4 text-sm">{c.noWritableCalendar}</p>;
  else if (mode.kind === "edit" && loaded.error && !editable)
    body = (
      <p role="alert" className="p-4 text-sm text-red-700 dark:text-red-400">
        {c.couldntLoadEvent(errorMessage(loaded.error, t))}
      </p>
    );
  else if (!initial)
    body = <p className="p-4 text-sm text-zinc-500">{c.loadingEvent}</p>;
  const form = body === undefined && initial !== undefined;

  return (
    <section
      aria-labelledby={headingId}
      data-own-keys=""
      className="flex h-full min-h-0 flex-col bg-white dark:bg-zinc-950"
    >
      <div className="flex items-center gap-2 border-b border-zinc-200 p-3 dark:border-zinc-800">
        <h2 id={headingId} className="min-w-0 flex-1 text-lg font-semibold">
          {mode.kind === "new" ? c.newEvent : c.editEvent}
        </h2>
        {!form && (
          <IconButton label={t.common.close} icon="x" onClick={onClose} />
        )}
      </div>
      {initial && form ? (
        <Form
          key={`${key}#${String(kept?.opening ?? 0)}`}
          formKey={key}
          mode={mode}
          initial={initial}
          editable={editable}
          calendars={calendars}
          fallback={fallback}
          onClose={onClose}
          onDeleted={onDeleted}
        />
      ) : (
        body
      )}
    </section>
  );
}

const field =
  "rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 focus:outline-none disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 pointer-coarse:min-h-11";

function Form({
  formKey,
  mode,
  initial,
  editable,
  calendars,
  fallback,
  onClose,
  onDeleted,
}: {
  formKey: string;
  mode: EditorMode;
  /** The values it starts with (unless the store has them already). */
  initial: EventFormValues;
  editable: EditableEvent | undefined;
  calendars: readonly WritableCalendar[];
  fallback: WritableCalendar | undefined;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const c = t.calendar;
  const store = useUiStore();
  const ask = useAsk();
  const actions = useEventActions();
  const reopen = useReopenEditor();
  const form = useUi((state) => state.eventForm);
  const spellcheck = useUi((state) => state.settings.spellcheck);
  const titleRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const ids = {
    title: useId(),
    start: useId(),
    end: useId(),
    repeat: useId(),
    ends: useId(),
    until: useId(),
    calendar: useId(),
    video: useId(),
    location: useId(),
    guests: useId(),
    description: useId(),
    problem: useId(),
    showAs: useId(),
  };

  const placed = mode.kind === "edit" ? mode.placed : undefined;
  // The store has the values once the editor opened (and keeps changes).
  const values = form?.key === formKey ? form.values : initial;
  const dirty = form?.key === formKey && form.dirty;

  // Put the starting values into the store (the calendar shows them as a
  // ghost); a new suggested time from the route replaces the times.
  const from = mode.kind === "new" ? mode.from : "";
  const to = mode.kind === "new" ? mode.to : "";
  const suggested = useRef(`${from}/${to}`);
  useEffect(() => {
    const current = store.getState().eventForm;
    const other = suggested.current !== `${from}/${to}`;
    suggested.current = `${from}/${to}`;
    if (current?.key !== formKey) {
      // Another event's changes: the calendar asks about them first.
      if (current?.dirty) return;
      store.getState().setEventForm({
        key: formKey,
        values: initial,
        dirty: false,
        ...(editable ? { base: editable } : {}),
      });
    } else if (mode.kind === "new" && other)
      store.getState().setEventForm({
        ...current,
        values: {
          ...current.values,
          allDay: initial.allDay,
          startDate: initial.startDate,
          startTime: initial.startTime,
          endDate: initial.endDate,
          endTime: initial.endTime,
          ...(current.values.showAsChosen ? {} : { showAs: initial.showAs }),
        },
      });
    // Only when the editor opens or the route suggests another time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formKey, from, to]);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const update = (patch: Partial<EventFormValues>) => {
    store.getState().setEventForm({
      ...(form?.key === formKey
        ? form
        : { key: formKey, ...(editable ? { base: editable } : {}) }),
      values: { ...values, ...patch },
      dirty: true,
    });
  };

  const chosen =
    calendars.find((entry) => calendarKey(entry) === values.calendar) ??
    fallback;
  const calendar = placed?.calendar ?? chosen?.calendar;
  const source = placed?.source ?? chosen?.source;
  const maxReminders =
    editable?.maxReminders ?? source?.provider.maxReminders ?? 0;
  const invalid = endsBeforeStart(values);
  const videoCall = calendar?.videoCall;
  const videoFixed = editable?.videoCallFixed === true && values.videoCall;
  const colors = useEventColors(useCalendarSources());
  const ownColors = colors.get(source?.key ?? "");
  const showAsOptions = source?.provider.showAsOptions ?? [];
  const attachments = source?.provider.attachments;
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const tooMuch = attachments
    ? filesProblem(values.files, attachments, t)
    : null;
  // Google wants a permission of its own for new files.
  const needsAccess = useFileAccess(source) !== "granted";
  const fileBlocked =
    tooMuch !== null ||
    (needsAccess && values.files.some((file) => file.content !== undefined));
  const addFiles = (files: readonly File[]) => {
    if (!attachments || files.length === 0) return;
    const all = [...values.files, ...draftFiles(files)];
    const problem = filesProblem(all, attachments, t);
    setFileProblem(problem);
    if (problem === null) update({ files: all });
  };
  const zone =
    editable && "dateTime" in editable.draft.start
      ? editable.draft.start.timeZone
      : undefined;

  const finish = () => {
    store.getState().setEventForm(null);
    onClose();
  };

  const save = async () => {
    if (busy || invalid || fileBlocked) return;
    setBusy(true);
    try {
      if (mode.kind === "new") {
        if (!chosen) return;
        const draft = draftOf(values, chosen.calendar.id);
        const created = await actions.create(chosen.source, draft, {
          reopen: (why) => {
            void reopen({ mode, values }, why);
          },
        });
        if (!created) return;
        store
          .getState()
          .updateSettings({ lastEventCalendar: calendarKey(chosen) });
        finish();
        return;
      }
      if (!editable) return;
      const before = editable.draft;
      const after = draftOf(values, before.calendarId, zone ?? localZone());
      const changes = changesOf(before, after);
      if (Object.keys(changes).length === 0) {
        finish();
        return;
      }
      const ok = await actions.update(mode.placed, changes, {
        firstOccurrence: editable.firstOccurrence,
        reopen: (why) => {
          void reopen({ mode, values, base: editable }, why);
        },
      });
      if (ok) finish();
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (dirty) {
      if ((await ask(discardQuestion(t))) === null) return;
    }
    finish();
  };

  const remove = async () => {
    if (!placed || busy) return;
    setBusy(true);
    try {
      const ok = await actions.remove(placed, {
        firstOccurrence: editable?.firstOccurrence ?? false,
      });
      if (!ok) return;
      store.getState().setEventForm(null);
      onDeleted();
    } finally {
      setBusy(false);
    }
  };

  // Ctrl/⌘+Enter saves, Escape cancels. Listened for on the document, so
  // fields inside (address suggestions) handle and stop them first.
  const onKeyDown = useRef<(event: globalThis.KeyboardEvent) => void>(
    () => undefined,
  );
  useEffect(() => {
    onKeyDown.current = (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void save();
      } else if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        void cancel();
      }
    };
  });
  const formRef = useRef<HTMLFormElement>(null);
  const dropping = useEventFileDrop(
    formRef,
    attachments ? addFiles : undefined,
  );
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (
        event.target instanceof Node &&
        formRef.current?.contains(event.target)
      )
        onKeyDown.current(event);
    };
    document.addEventListener("keydown", listener);
    return () => {
      document.removeEventListener("keydown", listener);
    };
  }, []);

  const day = parseDay(values.startDate);
  const repeatLabel = (kind: Repeat["kind"]) => {
    const kinds = c.repeatKinds;
    switch (kind) {
      case "daily":
      case "weekdays":
      case "custom":
        return kinds[kind]();
      case "weekly":
        return kinds.weekly(
          new Intl.DateTimeFormat(t.locale, { weekday: "long" }).format(day),
        );
      case "monthly":
        return kinds.monthly(day.getDate());
      case "yearly":
        return kinds.yearly(
          new Intl.DateTimeFormat(t.locale, {
            day: "numeric",
            month: "long",
          }).format(day),
        );
    }
  };
  const kinds: Repeat["kind"][] = [
    "daily",
    "weekdays",
    "weekly",
    "monthly",
    "yearly",
    ...(editable?.draft.repeat?.kind === "custom" ? ["custom" as const] : []),
  ];
  const repeating = values.repeat !== "none" && values.repeat !== "custom";

  return (
    <form
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      noValidate
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {dropping && (
        <div className="pointer-events-none absolute inset-1 z-10 grid place-items-center rounded-lg border-2 border-dashed border-blue-500 bg-blue-50/90 p-4 text-center text-sm font-medium text-blue-900 dark:bg-blue-950/90 dark:text-blue-100">
          {c.files.drop}
        </div>
      )}
      {/* `relative`: hidden labels are absolute, and would make the page itself scroll. */}
      <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        <div>
          <label htmlFor={ids.title} className="sr-only">
            {c.titleLabel}
          </label>
          <input
            ref={titleRef}
            id={ids.title}
            value={values.title}
            placeholder={c.titlePlaceholder}
            autoComplete="off"
            spellCheck={spellcheck}
            onChange={(event) => {
              update({ title: event.target.value });
            }}
            className="w-full border-b border-zinc-300 bg-transparent px-1 py-1.5 text-lg font-semibold focus:border-blue-500 focus:outline-none dark:border-zinc-700"
          />
        </div>

        <Row icon="clock">
          <label className="flex items-center gap-2 pointer-coarse:min-h-11">
            <input
              type="checkbox"
              checked={values.allDay}
              onChange={(event) => {
                const allDay = event.target.checked;
                // A timed event's default reminders don't fit all day.
                const defaults = (calendar?.defaultReminders ?? [])
                  .slice(0, maxReminders)
                  .join();
                update({
                  allDay,
                  ...(values.showAsChosen
                    ? {}
                    : { showAs: defaultShowAs(allDay) }),
                  ...(allDay && values.reminders.join() === defaults
                    ? { reminders: [] }
                    : !allDay &&
                        mode.kind === "new" &&
                        values.reminders.length === 0
                      ? {
                          reminders: (calendar?.defaultReminders ?? []).slice(
                            0,
                            maxReminders,
                          ),
                        }
                      : {}),
                });
              }}
              className="size-4"
            />
            {c.allDay}
          </label>
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">{c.starts}</legend>
            <span aria-hidden="true" className="w-12 text-zinc-500">
              {c.starts}
            </span>
            <input
              id={ids.start}
              type="date"
              aria-label={c.startDate}
              value={values.startDate}
              required
              onChange={(event) => {
                if (event.target.value)
                  update(
                    withStart(values, event.target.value, values.startTime),
                  );
              }}
              className={field}
            />
            {!values.allDay && (
              <input
                type="time"
                step={900}
                aria-label={c.startTime}
                value={values.startTime}
                onChange={(event) => {
                  if (event.target.value)
                    update(
                      withStart(values, values.startDate, event.target.value),
                    );
                }}
                className={field}
              />
            )}
          </fieldset>
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">{c.ends}</legend>
            <span aria-hidden="true" className="w-12 text-zinc-500">
              {c.ends}
            </span>
            <input
              id={ids.end}
              type="date"
              aria-label={c.endDate}
              value={values.endDate}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? ids.problem : undefined}
              onChange={(event) => {
                if (event.target.value) update({ endDate: event.target.value });
              }}
              className={field}
            />
            {!values.allDay && (
              <input
                type="time"
                step={900}
                aria-label={c.endTime}
                value={values.endTime}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? ids.problem : undefined}
                onChange={(event) => {
                  if (event.target.value)
                    update({ endTime: event.target.value });
                }}
                className={field}
              />
            )}
          </fieldset>
          {invalid && (
            <p
              id={ids.problem}
              role="alert"
              className="text-red-700 dark:text-red-400"
            >
              {c.endsBeforeStart}
            </p>
          )}
          {zone && zone !== localZone() && (
            <p className="text-xs text-zinc-500">{c.plannedIn(zone)}</p>
          )}
        </Row>

        <Row icon="repeat">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={ids.repeat} className="sr-only">
              {c.repeatLabel}
            </label>
            <select
              id={ids.repeat}
              value={values.repeat}
              onChange={(event) => {
                update({
                  repeat: event.target.value as EventFormValues["repeat"],
                });
              }}
              className={`${field} max-w-full`}
            >
              <option value="none">{c.repeatNone}</option>
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {repeatLabel(kind)}
                </option>
              ))}
            </select>
          </div>
          {repeating && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={ids.ends} className="text-zinc-500">
                {c.repeatEnds}
              </label>
              <select
                id={ids.ends}
                value={values.until ? "on" : "never"}
                onChange={(event) => {
                  update({
                    until:
                      event.target.value === "on"
                        ? values.until || values.endDate
                        : "",
                  });
                }}
                className={field}
              >
                <option value="never">{c.endsNever}</option>
                <option value="on">{c.endsOn}</option>
              </select>
              {values.until && (
                <input
                  id={ids.until}
                  type="date"
                  aria-label={c.untilLabel}
                  value={values.until}
                  min={values.startDate}
                  onChange={(event) => {
                    if (event.target.value)
                      update({ until: event.target.value });
                  }}
                  className={field}
                />
              )}
            </div>
          )}
        </Row>

        {maxReminders > 0 && (
          <Row icon="bell">
            {values.reminders.length === 0 && (
              <p className="py-1.5 text-zinc-500">{c.reminders.none}</p>
            )}
            {values.reminders.map((minutes, index) => {
              const label = reminderLabel(minutes, values.allDay, t);
              return (
                <div key={index} className="flex items-center gap-1">
                  <select
                    aria-label={c.reminders.numbered(index + 1)}
                    value={minutes}
                    onChange={(event) => {
                      const next = [...values.reminders];
                      next[index] = Number(event.target.value);
                      update({ reminders: next });
                    }}
                    className={`${field} max-w-full`}
                  >
                    {reminderChoices(minutes, values.allDay).map((choice) => (
                      <option key={choice} value={choice}>
                        {reminderLabel(choice, values.allDay, t)}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={c.reminders.remove(label)}
                    icon="x"
                    onClick={() => {
                      update({
                        reminders: values.reminders.filter(
                          (_, other) => other !== index,
                        ),
                      });
                    }}
                  />
                </div>
              );
            })}
            {values.reminders.length < maxReminders && (
              <button
                type="button"
                onClick={() => {
                  const presets = values.allDay
                    ? ALL_DAY_REMINDERS
                    : TIMED_REMINDERS;
                  const fresh =
                    presets.find(
                      (minutes) =>
                        minutes !== 0 && !values.reminders.includes(minutes),
                    ) ?? 0;
                  update({ reminders: [...values.reminders, fresh] });
                }}
                className="flex items-center gap-1 rounded-md px-1 py-1 text-blue-700 hover:underline dark:text-blue-300 pointer-coarse:min-h-11"
              >
                <Icon name="plus" className="size-3.5" />
                {c.reminders.add}
              </button>
            )}
          </Row>
        )}

        <Row icon="calendar">
          {mode.kind === "new" ? (
            <>
              <label htmlFor={ids.calendar} className="sr-only">
                {c.calendarLabel}
              </label>
              <select
                id={ids.calendar}
                value={chosen ? calendarKey(chosen) : ""}
                onChange={(event) => {
                  const next = calendars.find(
                    (entry) => calendarKey(entry) === event.target.value,
                  );
                  const defaults = (entry: WritableCalendar | undefined) =>
                    (entry?.calendar.defaultReminders ?? [])
                      .slice(0, entry?.source.provider.maxReminders ?? 0)
                      .join();
                  // Reminders follow the calendar's defaults until changed.
                  const untouched =
                    values.allDay ||
                    values.reminders.join() === defaults(chosen);
                  const options = next?.source.provider.showAsOptions ?? [];
                  update({
                    calendar: event.target.value,
                    ...(next && next.source !== chosen?.source
                      ? {
                          colorIds: carriedColors(
                            values.colorIds,
                            ownColors,
                            colors.get(next.source.key),
                          ),
                          ...(options.includes(values.showAs)
                            ? {}
                            : { showAs: "busy" as const }),
                        }
                      : {}),
                    ...(untouched && !values.allDay
                      ? {
                          reminders: (
                            next?.calendar.defaultReminders ?? []
                          ).slice(0, next?.source.provider.maxReminders ?? 0),
                        }
                      : {}),
                  });
                }}
                className={`${field} max-w-full`}
              >
                {groups(calendars).map(({ label, entries }) => (
                  <optgroup key={label} label={label}>
                    {entries.map((entry) => (
                      <option
                        key={calendarKey(entry)}
                        value={calendarKey(entry)}
                      >
                        {entry.calendar.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </>
          ) : (
            placed && (
              <p className="py-1.5">
                {c.calendarLine(placed.calendar.name, placed.source.label)}
              </p>
            )
          )}
        </Row>

        {ownColors && calendar && (
          <Row icon={ownColors.several ? "tag" : "droplet"}>
            <EventColorField
              colors={ownColors}
              calendarColor={calendar.color}
              value={values.colorIds}
              onChange={(colorIds) => {
                update({ colorIds });
              }}
            />
          </Row>
        )}

        {showAsOptions.length > 1 && (
          <Row icon="eye">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={ids.showAs} className="text-zinc-500">
                {c.showAs.label}
              </label>
              <select
                id={ids.showAs}
                value={values.showAs}
                onChange={(event) => {
                  update({
                    showAs: event.target.value as ShowAs,
                    showAsChosen: true,
                  });
                }}
                className={`${field} max-w-full`}
              >
                {showAsOptions.map((option) => (
                  <option key={option} value={option}>
                    {c.showAs.options[option]}
                  </option>
                ))}
              </select>
            </div>
          </Row>
        )}

        {videoCall && (
          <Row icon="video">
            <label className="flex items-center gap-2 pointer-coarse:min-h-11">
              <input
                id={ids.video}
                type="checkbox"
                checked={values.videoCall}
                disabled={videoFixed}
                onChange={(event) => {
                  update({ videoCall: event.target.checked });
                }}
                className="size-4"
              />
              {c.videoCalls[videoCall]}
            </label>
            {videoFixed && (
              <p className="text-xs text-zinc-500">{c.teamsFixed}</p>
            )}
          </Row>
        )}

        <Row icon="map-pin">
          <label htmlFor={ids.location} className="sr-only">
            {c.location}
          </label>
          <input
            id={ids.location}
            value={values.location}
            spellCheck={false}
            placeholder={c.locationPlaceholder}
            autoComplete="off"
            onChange={(event) => {
              update({ location: event.target.value });
            }}
            className={`${field} w-full`}
          />
        </Row>

        {source?.accountId && (
          <Row icon="users">
            <div className="rounded-md border border-zinc-300 dark:border-zinc-700">
              <AddressField
                id={ids.guests}
                label={c.guestsLabel}
                hideLabel
                placeholder={c.guestsLabel}
                accountId={source.accountId}
                value={values.guests}
                onChange={(guests) => {
                  update({ guests });
                }}
              />
            </div>
            {values.guests.length > 0 &&
              source.provider.guestNotices !== "ask" && (
                <p className="text-xs text-zinc-500">
                  {source.provider.guestNotices === "always"
                    ? c.guestsNotified
                    : c.guestsNotNotified}
                </p>
              )}
          </Row>
        )}

        <div className="flex h-40 flex-col overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
          <RichTextEditor
            id={ids.description}
            label={c.description}
            placeholder={c.descriptionPlaceholder}
            initialHtml={values.descriptionHtml}
            focusOnOpen={false}
            onChange={(descriptionHtml) => {
              update({ descriptionHtml });
            }}
          />
        </div>

        {attachments && attachments.maxBytes > 0 && (
          <Row icon="paperclip">
            <EventFilesField
              attachments={attachments}
              files={values.files}
              hasGuests={values.guests.length > 0}
              needsAccess={needsAccess}
              problem={fileProblem ?? tooMuch}
              onAdd={addFiles}
              onChange={(files) => {
                setFileProblem(null);
                update({ files });
              }}
            />
          </Row>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-zinc-200 p-3 pb-[calc(0.75rem+var(--safe-bottom))] dark:border-zinc-800">
        {placed && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy}
            className="rounded-md px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 dark:text-red-400 dark:hover:bg-red-950 pointer-coarse:min-h-11"
          >
            {t.common.delete}
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => void cancel()}
          className="rounded-md px-3 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
        >
          {t.common.cancel}
        </button>
        <button
          type="submit"
          disabled={busy || invalid || fileBlocked}
          className="rounded-md bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 pointer-coarse:min-h-11"
        >
          {t.common.save}
        </button>
      </div>
    </form>
  );
}

/** A line of the form with its icon. */
function Row({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <Icon name={icon} className="mt-2 size-4 shrink-0 text-zinc-500" />
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </div>
  );
}

/** Calendars grouped by their account (or subscription). */
function groups(
  calendars: readonly WritableCalendar[],
): { label: string; entries: WritableCalendar[] }[] {
  const byLabel = new Map<string, WritableCalendar[]>();
  for (const entry of calendars) {
    const list = byLabel.get(entry.source.label) ?? [];
    list.push(entry);
    byLabel.set(entry.source.label, list);
  }
  return [...byLabel].map(([label, entries]) => ({ label, entries }));
}

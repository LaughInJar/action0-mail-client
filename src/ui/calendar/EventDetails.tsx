import { useMemo } from "react";
import { isAllDay } from "../../core/calendar";
import {
  useCalendarSources,
  useEventColors,
  useEventFiles,
  useLoadEventFile,
  type PlacedEvent,
} from "../../data/calendar";
import { useT } from "../../i18n/context";
import { buildMailDocument } from "../../security/mailDocument";
import { sanitizeMailHtml } from "../../security/sanitize";
import { errorMessage } from "../common/errorMessage";
import { FileList } from "../common/FileList";
import { Icon } from "../common/Icon";
import { IconButton } from "../common/IconButton";
import { SafeHtmlFrame } from "../reader/SafeHtmlFrame";
import { colorChoices } from "./colors";
import { ColorDot } from "./EventColorField";
import { eventColor, titleOf, whenText } from "./format";
import { reminderLabel } from "./reminderLabels";
import { RsvpButtons } from "./RsvpButtons";

/**
 * An event in full: when (and the zone it was planned in), where, the
 * meeting link, the description (sanitized, in the mail frame), its files,
 * organizer and guests with their answers, and the answer buttons for
 * invitations.
 */
export function EventDetails({
  placed,
  onClose,
  onEdit,
  onDelete,
}: {
  placed: PlacedEvent;
  onClose: () => void;
  /** It's yours to change: Edit and Delete show. */
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const t = useT();
  const c = t.calendar;
  const { event, calendar, source } = placed;
  const title = titleOf(event, t);
  const zone = "dateTime" in event.start ? event.start.timeZone : undefined;
  const ownZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const html = event.description?.html;
  const doc = useMemo(
    () =>
      html === undefined
        ? undefined
        : buildMailDocument(sanitizeMailHtml(html).html, {
            allowRemoteContent: false,
          }),
    [html],
  );
  const guests = event.attendees.filter((attendee) => !attendee.resource);
  const colors = useEventColors(useCalendarSources()).get(source.key);
  const categories =
    colors?.several && event.colorIds
      ? colorChoices(colors, event.colorIds, t).filter(({ id }) =>
          event.colorIds?.includes(id),
        )
      : [];

  return (
    <article
      aria-label={title}
      className="flex h-full min-h-0 flex-col bg-white dark:bg-zinc-950"
      style={eventColor(placed)}
    >
      <div className="flex items-start gap-2 border-b border-zinc-200 p-3 dark:border-zinc-800">
        <span
          aria-hidden="true"
          className="mt-1.5 size-3 shrink-0 rounded-sm bg-[var(--event-color)]"
        />
        <h2
          className={`min-w-0 flex-1 text-lg leading-snug font-semibold ${event.status === "cancelled" ? "line-through" : ""}`}
        >
          {title}
        </h2>
        {onEdit && (
          <IconButton label={t.common.edit} icon="pencil" onClick={onEdit} />
        )}
        {onDelete && (
          <IconButton label={t.common.delete} icon="trash" onClick={onDelete} />
        )}
        <IconButton label={c.closeEvent} icon="x" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        <div className="flex gap-3">
          <Icon name="clock" className="mt-0.5 size-4 shrink-0 text-zinc-500" />
          <div>
            <p>{whenText(event, t)}</p>
            {zone && zone !== ownZone && (
              <p className="text-xs text-zinc-500">{c.plannedIn(zone)}</p>
            )}
            {event.recurring && (
              <p className="flex items-center gap-1 text-xs text-zinc-500">
                <Icon name="repeat" className="size-3" />
                {c.repeats}
              </p>
            )}
            {event.status === "cancelled" && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">
                {c.cancelled}
              </p>
            )}
            {event.status === "tentative" && (
              <p className="text-xs text-zinc-500">{c.tentativeEvent}</p>
            )}
            {event.showAs !== undefined && event.showAs !== "busy" && (
              <p className="text-xs text-zinc-500">
                {c.showAs.shownAs(c.showAs.options[event.showAs])}
              </p>
            )}
          </div>
        </div>

        {categories.length > 0 && (
          <div className="flex gap-3">
            <Icon name="tag" className="mt-0.5 size-4 shrink-0 text-zinc-500" />
            <ul
              aria-label={c.eventColour.categories}
              className="flex min-w-0 flex-wrap gap-x-3 gap-y-1"
            >
              {categories.map(({ id, name, color }) => (
                <li key={id} className="flex min-w-0 items-center gap-1.5">
                  <ColorDot color={color} />
                  <span className="truncate">{name}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(event.reminders?.length ?? 0) > 0 && (
          <div className="flex gap-3">
            <Icon
              name="bell"
              className="mt-0.5 size-4 shrink-0 text-zinc-500"
            />
            <p>
              <span className="sr-only">{c.reminders.label}: </span>
              {(event.reminders ?? [])
                .map((minutes) => reminderLabel(minutes, isAllDay(event), t))
                .join(", ")}
            </p>
          </div>
        )}

        {event.location && (
          <div className="flex gap-3">
            <Icon
              name="map-pin"
              className="mt-0.5 size-4 shrink-0 text-zinc-500"
            />
            <a
              href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(event.location)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-700 underline-offset-2 hover:underline dark:text-blue-300"
              aria-label={`${c.location}: ${event.location}`}
            >
              {event.location}
            </a>
          </div>
        )}

        {event.meetingUrl && /^https:\/\//i.test(event.meetingUrl) && (
          <a
            href={event.meetingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 pointer-coarse:min-h-11"
          >
            <Icon name="video" className="size-4" />
            {c.join}
          </a>
        )}

        {event.myResponse !== undefined && source.provider.canRespond && (
          <RsvpButtons source={source} event={event} />
        )}

        {(event.organizer !== undefined || guests.length > 0) && (
          <div className="flex gap-3">
            <Icon
              name="users"
              className="mt-0.5 size-4 shrink-0 text-zinc-500"
            />
            <div className="min-w-0 flex-1">
              {guests.length > 0 && (
                <p className="font-medium">{c.guests(guests.length)}</p>
              )}
              <ul className="mt-1 space-y-1">
                {event.organizer && (
                  <li className="truncate">
                    {event.organizer.name ?? event.organizer.address}
                    <span className="text-xs text-zinc-500">
                      {" "}
                      · {c.organizer}
                    </span>
                  </li>
                )}
                {guests
                  .filter(
                    (guest) =>
                      guest.address.address.toLowerCase() !==
                      event.organizer?.address.toLowerCase(),
                  )
                  .map((guest) => (
                    <li key={guest.address.address} className="truncate">
                      {guest.address.name ?? guest.address.address}
                      <span className="text-xs text-zinc-500">
                        {" "}
                        · {c.responses[guest.response]}
                        {guest.optional ? ` · ${c.optional}` : ""}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}

        {doc !== undefined && (
          <section aria-label={c.description}>
            <SafeHtmlFrame srcDoc={doc} title={c.description} />
          </section>
        )}
        {doc === undefined && event.description?.text && (
          <p className="break-words whitespace-pre-wrap">
            {event.description.text}
          </p>
        )}

        {event.hasAttachments && <EventFiles placed={placed} />}

        <p className="flex items-center gap-2 text-xs text-zinc-500">
          <Icon name="calendar" className="size-3.5" />
          {c.calendarLine(calendar.name, source.label)}
        </p>
        {event.webLink && /^https:\/\//i.test(event.webLink) && (
          <a
            href={event.webLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline dark:text-blue-300"
          >
            <Icon name="external-link" className="size-3.5" />
            {c.openOriginal}
          </a>
        )}
      </div>
    </article>
  );
}

/** An event's files, loaded when its details open. */
function EventFiles({ placed }: { placed: PlacedEvent }) {
  const t = useT();
  const c = t.calendar.files;
  const { data: files, error } = useEventFiles(placed);
  const load = useLoadEventFile(placed);
  if (files?.length === 0) return null;
  return (
    <section aria-label={c.label} className="flex gap-3">
      <Icon name="paperclip" className="mt-0.5 size-4 shrink-0 text-zinc-500" />
      <div className="min-w-0 flex-1">
        {files ? (
          <FileList
            files={files.map((file) => ({ ...file, filename: file.name }))}
            load={load}
          />
        ) : error ? (
          <p role="alert" className="text-red-700 dark:text-red-400">
            {c.couldntLoad(errorMessage(error, t))}
          </p>
        ) : (
          <p className="text-zinc-500">{c.loading}</p>
        )}
      </div>
    </section>
  );
}

import { useState } from "react";
import type { EventColors, Rsvp } from "../../core/calendar";
import {
  useCalendarSources,
  useEventColors,
  type PlacedEvent,
} from "../../data/calendar";
import { canChange, canMark, type EventMarks } from "../../data/eventEdits";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import { useUiStore } from "../../state/context";
import type { MenuPosition } from "../../state/uiStore";
import { copyText } from "../common/clipboard";
import { ContextMenu, type MenuEntry } from "../common/ContextMenu";
import { grouped } from "../common/menuEntries";
import { colorChoices } from "./colors";
import { eventKey, titleOf } from "./format";
import { useAnswer } from "./useAnswer";

const ANSWERS: readonly Rsvp[] = ["accepted", "tentative", "declined"];

/** Props of {@link EventMenu}. */
export interface EventMenuProps {
  readonly placed: PlacedEvent;
  readonly at: MenuPosition;
  /** Shows its colours (or categories), or what it can show as, instead. */
  readonly section?: "color" | "showAs";
  readonly onOpen: (placed: PlacedEvent) => void;
  readonly onEdit: (placed: PlacedEvent) => void;
  readonly onDelete: (placed: PlacedEvent) => void;
  /** Sets its colour, or how its time shows. */
  readonly onMark: (placed: PlacedEvent, marks: EventMarks) => void;
  readonly onClose: () => void;
}

/**
 * The context menu of a calendar event: open it, edit or delete it (your
 * own events in writable calendars), its colour and busy/free (also on
 * invitations: they're your own), join its meeting, and answer invitations.
 */
export function EventMenu(props: EventMenuProps) {
  const { placed, section } = props;
  const colors = useEventColors(useCalendarSources()).get(placed.source.key);
  if (section === "color" && colors)
    return colors.several ? (
      <CategoriesMenu {...props} colors={colors} />
    ) : (
      <ColorMenu {...props} colors={colors} />
    );
  if (section === "showAs") return <ShowAsMenu {...props} />;
  return <MainMenu {...props} colors={colors} />;
}

/** The colour of one event: its calendar's, or another. */
function ColorMenu({
  placed,
  at,
  colors,
  onMark,
  onClose,
}: EventMenuProps & { readonly colors: EventColors }) {
  const t = useT();
  const { event, calendar } = placed;
  const [chosen] = event.colorIds ?? [];
  const entry = (
    id: string | undefined,
    label: string,
    swatch: string,
  ): MenuEntry => ({
    id: `color-${id ?? "calendar"}`,
    label,
    swatch,
    checked: chosen === id,
    run: () => {
      if (chosen !== id)
        onMark(placed, { colorIds: id === undefined ? [] : [id] });
    },
  });
  return (
    <ContextMenu
      label={t.calendar.eventColour.label}
      title={t.calendar.eventColour.label}
      at={at}
      entries={[
        entry(undefined, t.calendar.eventColour.ofCalendar, calendar.color),
        ...colorChoices(colors, event.colorIds ?? [], t).map((choice) =>
          entry(choice.id, choice.name, choice.color ?? ""),
        ),
      ]}
      onClose={onClose}
    />
  );
}

/** An event's categories: several, set when the menu closes (Esc: left as they were). */
function CategoriesMenu({
  placed,
  at,
  colors,
  onMark,
  onClose,
}: EventMenuProps & { readonly colors: EventColors }) {
  const t = useT();
  const before = placed.event.colorIds ?? [];
  const [chosen, setChosen] = useState(before);
  const apply = () => {
    onClose();
    if (
      chosen.length !== before.length ||
      chosen.some((id) => !before.includes(id))
    )
      onMark(placed, { colorIds: chosen });
  };
  return (
    <ContextMenu
      label={t.calendar.eventColour.categories}
      title={t.calendar.eventColour.categories}
      at={at}
      entries={[
        ...colorChoices(colors, before, t).map(
          ({ id, name, color }): MenuEntry => ({
            id: `category-${id}`,
            label: name,
            swatch: color ?? "",
            checked: chosen.includes(id),
            keepOpen: true,
            run: () => {
              setChosen(
                chosen.includes(id)
                  ? chosen.filter((other) => other !== id)
                  : [...chosen, id],
              );
            },
          }),
        ),
        {
          id: "apply",
          label: t.labels.apply,
          icon: "check",
          divider: true,
          // Closing applies.
          run: () => undefined,
        },
      ]}
      onClose={apply}
      onEscape={onClose}
    />
  );
}

/** How an event's time shows to others. */
function ShowAsMenu({ placed, at, onMark, onClose }: EventMenuProps) {
  const t = useT();
  const { event, source } = placed;
  const current = event.showAs ?? "busy";
  return (
    <ContextMenu
      label={t.calendar.showAs.label}
      title={t.calendar.showAs.label}
      at={at}
      entries={source.provider.showAsOptions.map((option) => ({
        id: `show-as-${option}`,
        label: t.calendar.showAs.options[option],
        checked: option === current,
        run: () => {
          if (option !== current) onMark(placed, { showAs: option });
        },
      }))}
      onClose={onClose}
    />
  );
}

function MainMenu({
  placed,
  at,
  colors,
  onOpen,
  onEdit,
  onDelete,
  onClose,
}: EventMenuProps & { readonly colors: EventColors | undefined }) {
  const t = useT();
  const m = t.menus;
  const store = useUiStore();
  const { openExternal } = usePlatform();
  const answer = useAnswer();
  const { event, source } = placed;
  const title = titleOf(event, t);
  const meeting =
    event.meetingUrl && /^https:\/\//i.test(event.meetingUrl)
      ? event.meetingUrl
      : undefined;

  const opening: MenuEntry[] = [
    {
      id: "open",
      label: m.open,
      icon: "calendar",
      run: () => {
        onOpen(placed);
      },
    },
    ...(canChange(placed)
      ? [
          {
            id: "edit",
            label: m.edit,
            icon: "pencil" as const,
            run: () => {
              onEdit(placed);
            },
          },
        ]
      : []),
  ];
  const openSection = (section: "color" | "showAs") => () => {
    store.getState().setContextMenu({
      kind: "event",
      eventKey: eventKey(placed),
      at,
      section,
    });
  };
  const c = t.calendar;
  const marking: MenuEntry[] = canMark(placed)
    ? [
        ...(colors && colors.colors.length + (event.colorIds?.length ?? 0) > 0
          ? [
              {
                id: "color",
                label: colors.several
                  ? c.eventColour.categoriesMenu
                  : c.eventColour.menu,
                icon: colors.several ? ("tag" as const) : ("droplet" as const),
                run: openSection("color"),
              },
            ]
          : []),
        ...(source.provider.showAsOptions.length > 1
          ? [
              {
                id: "show-as",
                label: c.showAs.menu,
                icon: "eye" as const,
                run: openSection("showAs"),
              },
            ]
          : []),
      ]
    : [];
  const joining: MenuEntry[] = meeting
    ? [
        {
          id: "join",
          label: m.joinMeeting,
          icon: "video",
          run: () => {
            openExternal(meeting);
          },
        },
        {
          id: "copy-link",
          label: m.copyMeetingLink,
          icon: "link",
          run: () => {
            copyText(meeting, store, t);
          },
        },
      ]
    : [];
  const answering: MenuEntry[] =
    event.myResponse !== undefined && source.provider.canRespond
      ? ANSWERS.map((value) => ({
          id: `answer-${value}`,
          label: m.answers[value],
          checked: event.myResponse === value,
          run: () => {
            answer(source, event, value);
          },
        }))
      : [];
  const deleting: MenuEntry[] = canChange(placed)
    ? [
        {
          id: "delete",
          label: m.delete,
          icon: "trash",
          danger: true,
          run: () => {
            onDelete(placed);
          },
        },
      ]
    : [];
  return (
    <ContextMenu
      label={title}
      title={title}
      at={at}
      entries={grouped(opening, marking, joining, answering, deleting)}
      onClose={onClose}
    />
  );
}

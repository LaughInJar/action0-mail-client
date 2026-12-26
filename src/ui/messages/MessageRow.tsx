import { memo } from "react";
import { formatListDate, formatSendAt } from "../common/format";
import { Icon } from "../common/Icon";
import type { RowView } from "./rowView";
import type { SwipeTone } from "./swipeActions";
import type { RowSwipe } from "./useRowSwipe";
import { useT } from "../../i18n/context";

/** Props of {@link MessageRow}. */
export interface MessageRowProps {
  readonly domId: string;
  /** What the row shows (a message or a conversation). */
  readonly view: RowView;
  /** The cursor is on this row (it is shown in the reader). */
  readonly focused: boolean;
  /** Part of the selection the next action would apply to. */
  readonly selected: boolean;
  /** Show checkboxes (a multi-selection exists). */
  readonly selectionMode: boolean;
  /** Can be dragged onto the mailbox tree (mouse only). */
  readonly draggable: boolean;
  /** The star toggles on click (the list handles the click). */
  readonly starrable: boolean;
  /** One line instead of two (the density setting). */
  readonly compact: boolean;
  /** The row is being swiped: the strip behind it. */
  readonly swipe?: RowSwipe;
}

const STRIP: Readonly<Record<SwipeTone, string>> = {
  green: "bg-green-700",
  red: "bg-red-700",
  blue: "bg-blue-700",
  amber: "bg-amber-700",
  violet: "bg-violet-700",
  zinc: "bg-zinc-600",
};

/** What letting go does, on the side the row uncovers (the row's menu has it too). */
function SwipeStrip({ side, item, armed }: RowSwipe) {
  return (
    <div
      aria-hidden="true"
      data-swipe={armed ? "armed" : "moving"}
      className={`absolute inset-0 flex items-center gap-3 px-5 text-sm font-medium text-white ${STRIP[item.tone]} ${side === "left" ? "flex-row-reverse" : ""}`}
    >
      <Icon
        name={item.icon}
        className={`size-5 shrink-0 transition-transform motion-reduce:transition-none ${armed ? "scale-135" : ""}`}
      />
      <span>{item.label}</span>
    </div>
  );
}

/** One message (or conversation) in the list. Clicks are handled by the list (event delegation). */
export const MessageRow = memo(function MessageRow({
  domId,
  view,
  focused,
  selected,
  selectionMode,
  draggable,
  starrable,
  compact,
  swipe,
}: MessageRowProps) {
  const { unread } = view;
  const t = useT();
  const l = t.list;
  const who = (
    <>
      {view.who}
      {view.draft && (
        <span className="font-normal text-red-700 dark:text-red-400">
          {view.who ? ", " : ""}
          {l.draft}
        </span>
      )}
      {view.backFromSnooze && (
        <span className="ml-1.5 rounded bg-amber-100 px-1 text-xs font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">
          {t.snooze.backTag}
        </span>
      )}
      {view.count !== undefined && (
        <span className="ml-1 text-xs font-normal text-zinc-500">
          {view.count}
          <span className="sr-only">{l.messageCount}</span>
        </span>
      )}
    </>
  );
  const time = view.sendAt ? (
    // A scheduled mail: when it goes out.
    <time
      dateTime={view.sendAt}
      className="flex shrink-0 items-center gap-1 text-xs text-blue-700 tabular-nums dark:text-blue-300"
    >
      <Icon name="clock" className="size-3.5" />
      <span className="sr-only">{t.schedule.sendLater}: </span>
      {formatSendAt(view.sendAt, { locale: t.locale })}
    </time>
  ) : view.snoozedUntil ? (
    // A snoozed message: when it comes back.
    <time
      dateTime={view.snoozedUntil}
      className="flex shrink-0 items-center gap-1 text-xs text-amber-700 tabular-nums dark:text-amber-300"
    >
      <Icon name="clock" className="size-3.5" />
      {t.snooze.back(formatSendAt(view.snoozedUntil, { locale: t.locale }))}
    </time>
  ) : (
    <time
      dateTime={view.receivedAt}
      className={`shrink-0 text-xs tabular-nums ${unread ? "font-semibold text-blue-700 dark:text-blue-300" : "text-zinc-500"}`}
    >
      {formatListDate(view.receivedAt, { locale: t.locale })}
    </time>
  );
  const subjectAndSnippet = (
    <p className="min-w-0 flex-1 truncate text-sm text-zinc-500 dark:text-zinc-400">
      <span
        className={
          unread
            ? "font-semibold text-zinc-900 dark:text-zinc-100"
            : "text-zinc-700 dark:text-zinc-300"
        }
      >
        {view.subject || t.common.noSubject}
      </span>
      {view.snippet && <> — {view.snippet}</>}
    </p>
  );
  const markers = (
    <>
      {view.hasAttachments && (
        <>
          <Icon name="paperclip" className="size-3.5 shrink-0 text-zinc-400" />
          <span className="sr-only">{l.hasAttachments}</span>
        </>
      )}
      {starrable ? (
        // Clicks are handled by the list; `s` is the keyboard path.
        <span
          data-star=""
          title={view.flagged ? t.actions.unstarButton : t.actions.starButton}
          className={`-m-1 grid shrink-0 place-items-center p-1 ${
            view.flagged
              ? ""
              : "invisible group-hover:visible pointer-coarse:hidden"
          }`}
        >
          <Icon
            name="star"
            className={`size-3.5 ${
              view.flagged
                ? "fill-amber-400 text-amber-500"
                : "text-zinc-400 hover:text-amber-500"
            }`}
          />
        </span>
      ) : (
        view.flagged && (
          <Icon
            name="star"
            className="size-3.5 shrink-0 fill-amber-400 text-amber-500"
          />
        )
      )}
      {view.flagged && <span className="sr-only">{l.starred}</span>}
      {view.account && (
        <span className="sr-only">{l.inAccount(view.account.email)}</span>
      )}
    </>
  );

  return (
    <div
      id={domId}
      role="option"
      aria-selected={selected}
      data-row-key={view.key}
      draggable={draggable}
      className={[
        "group relative cursor-default overflow-hidden border-b border-zinc-100 select-none dark:border-zinc-800/70",
        selected && selectionMode
          ? "bg-blue-100 dark:bg-blue-500/25"
          : focused
            ? "bg-blue-50 dark:bg-blue-500/15"
            : "hover:bg-zinc-50 dark:hover:bg-zinc-900",
        focused
          ? "in-focus-visible:ring-2 in-focus-visible:ring-blue-500 in-focus-visible:ring-inset"
          : "",
      ].join(" ")}
    >
      {swipe && <SwipeStrip {...swipe} />}
      <div
        data-row-content=""
        className={[
          "relative flex gap-3 px-3",
          compact
            ? "items-center py-1.5 pointer-coarse:min-h-11"
            : "py-2.5 pointer-coarse:py-3",
          // Covers the strip while it moves (dark: the focused tint, opaque).
          swipe
            ? focused
              ? "bg-blue-50 dark:bg-[#0e1b30]"
              : "bg-white dark:bg-zinc-950"
            : "",
        ].join(" ")}
      >
        {view.account && (
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0 w-[3px]"
            style={{ backgroundColor: view.account.color }}
          />
        )}
        <span
          className={`flex w-4 shrink-0 justify-center ${compact ? "" : "pt-1.5"}`}
        >
          {selectionMode ? (
            <span
              className={`grid size-4 place-items-center rounded border ${selected ? "border-blue-600 bg-blue-600 text-white" : "border-zinc-400 dark:border-zinc-500"}`}
            >
              {selected && <Icon name="check" className="size-3" />}
            </span>
          ) : (
            unread && (
              <span className="size-2 rounded-full bg-blue-600 dark:bg-blue-400">
                <span className="sr-only">{l.unread}</span>
              </span>
            )
          )}
        </span>
        {compact ? (
          <>
            <span
              className={`w-[30%] max-w-44 shrink-0 truncate text-sm ${unread ? "font-semibold" : ""}`}
            >
              {who}
            </span>
            {subjectAndSnippet}
            {markers}
            {time}
          </>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span
                className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-semibold" : ""}`}
              >
                {who}
              </span>
              {time}
            </div>
            <div className="flex items-center gap-2">
              {subjectAndSnippet}
              {markers}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

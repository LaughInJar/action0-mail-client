import { useId } from "react";
import type { EventColors } from "../../core/calendar";
import { useT } from "../../i18n/context";
import { Icon } from "../common/Icon";
import { colorChoices } from "./colors";

/** A colour's dot; hollow for a category without one. */
export function ColorDot({
  color,
  className = "size-3",
}: {
  color: string | undefined;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      style={color ? { backgroundColor: color } : {}}
      className={`shrink-0 rounded-full ${color ? "" : "border border-zinc-400"} ${className}`}
    />
  );
}

/**
 * The event editor's colour: one of a palette (or the calendar's), or any
 * number of the account's categories.
 */
export function EventColorField({
  colors,
  calendarColor,
  value,
  onChange,
}: {
  colors: EventColors;
  calendarColor: string;
  value: readonly string[];
  onChange: (colorIds: readonly string[]) => void;
}) {
  const t = useT();
  const c = t.calendar.eventColour;
  const group = useId();
  const choices = colorChoices(colors, value, t);

  if (colors.several)
    return choices.length === 0 ? (
      <p className="py-1.5 text-zinc-500">{c.noCategories}</p>
    ) : (
      <fieldset className="flex flex-wrap gap-1.5">
        <legend className="sr-only">{c.categories}</legend>
        {choices.map(({ id, name, color }) => {
          const checked = value.includes(id);
          return (
            <label
              key={id}
              className={`flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs focus-within:ring-2 focus-within:ring-blue-500 pointer-coarse:min-h-11 pointer-coarse:px-3.5 ${
                checked
                  ? "border-blue-600 bg-blue-50 font-medium text-blue-900 dark:border-blue-400 dark:bg-blue-950 dark:text-blue-100"
                  : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  onChange(
                    checked
                      ? value.filter((other) => other !== id)
                      : [...value, id],
                  );
                }}
                className="sr-only"
              />
              {checked ? (
                <Icon name="check" className="size-3 shrink-0" />
              ) : (
                <ColorDot color={color} />
              )}
              <span className="truncate">{name}</span>
              {checked && <ColorDot color={color} />}
            </label>
          );
        })}
      </fieldset>
    );

  const [chosen] = value;
  const swatches = [
    { id: undefined, name: c.ofCalendar, color: calendarColor },
    ...choices,
  ];
  return (
    <fieldset>
      <legend className="sr-only">{c.label}</legend>
      <div className="-ml-1 flex flex-wrap items-center">
        {swatches.map(({ id, name, color }) => (
          <label
            key={id ?? "calendar"}
            title={name}
            className="grid size-7 place-items-center pointer-coarse:size-11"
          >
            <input
              type="radio"
              name={group}
              aria-label={name}
              checked={chosen === id}
              onChange={() => {
                onChange(id === undefined ? [] : [id]);
              }}
              className="peer sr-only"
            />
            <span
              style={color ? { backgroundColor: color } : {}}
              className={`block size-5 border border-black/10 ring-offset-2 ring-offset-white peer-checked:ring-2 peer-checked:ring-zinc-500 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 dark:border-white/20 dark:ring-offset-zinc-950 dark:peer-checked:ring-zinc-300 ${id === undefined ? "rounded" : "rounded-full"}`}
            />
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-zinc-500">
        {swatches.find(({ id }) => id === chosen)?.name}
      </p>
    </fieldset>
  );
}

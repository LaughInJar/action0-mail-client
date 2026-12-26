import type { EventColors } from "../../core/calendar";
import { cssColor } from "../../core/eventColors";
import type { I18n } from "../../i18n/context";

/** A colour or category to choose, with its name in the interface's language. */
export interface ColorChoice {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
}

/**
 * What an event's colour (or categories) can be: what its calendar offers,
 * and what it has already, even if that isn't on offer (another program's
 * colour, a category that was deleted).
 */
export function colorChoices(
  { several, colors }: EventColors,
  current: readonly string[],
  t: I18n,
): readonly ColorChoice[] {
  const names = t.calendar.eventColour.names;
  return [
    ...colors.map(({ id, name, key, color }) => ({
      id,
      name: name ?? (key ? names[key] : id),
      ...(color === undefined ? {} : { color }),
    })),
    ...current
      .filter((id) => !colors.some((color) => color.id === id))
      .map((id) => {
        // A category may be called "red" without being it.
        const color = several ? undefined : cssColor(id);
        return { id, name: id, ...(color === undefined ? {} : { color }) };
      }),
  ];
}

import { describe, expect, it } from "vitest";
import { asCalendarId, type EventDraft } from "../../core/calendar";
import { CSS_COLORS, GOOGLE_COLORS } from "../../core/eventColors";
import { onlyMarks } from "../../data/eventEdits";
import { carriedColors, changesOf } from "./formValues";

const file = (id: string, content?: Blob) => ({
  id,
  name: `${id}.txt`,
  mimeType: "text/plain",
  ...(content ? { content } : {}),
});

const draft: EventDraft = {
  calendarId: asCalendarId("c"),
  title: "Lunch",
  start: { dateTime: "2026-10-14T10:00:00.000Z", timeZone: "Europe/Vienna" },
  end: { dateTime: "2026-10-14T11:00:00.000Z", timeZone: "Europe/Vienna" },
  location: "",
  descriptionHtml: "",
  guests: [],
  videoCall: false,
  repeat: null,
  reminders: [],
  colorIds: ["Team", "Important"],
  showAs: "busy",
  attachments: [file("a"), file("b")],
};

describe("changesOf", () => {
  it("names the files that came and went, and only those", () => {
    const added = file("new", new Blob(["x"]));
    expect(changesOf(draft, draft)).toEqual({});
    expect(
      changesOf(draft, { ...draft, attachments: [file("b"), added] }),
    ).toEqual({ attachments: { added: [added], removed: ["a"] } });
  });

  it("knows changes that are only the user's own", () => {
    const marks = changesOf(draft, {
      ...draft,
      colorIds: ["Team"],
      showAs: "free",
    });
    expect(marks).toEqual({ colorIds: ["Team"], showAs: "free" });
    expect(onlyMarks(marks)).toBe(true);
    expect(onlyMarks({ ...marks, title: "Dinner" })).toBe(false);
    // The same categories in another order are no change.
    expect(
      changesOf(draft, { ...draft, colorIds: ["Important", "Team"] }),
    ).toEqual({});
  });
});

describe("carriedColors", () => {
  const google = { several: false, colors: GOOGLE_COLORS };
  const server = { several: false, colors: CSS_COLORS };
  const outlook = (...names: string[]) => ({
    several: true,
    colors: names.map((name) => ({ id: name, name })),
  });

  it("keeps a colour both calendars have, whatever they call it", () => {
    expect(carriedColors(["11"], google, server)).toEqual(["crimson"]);
    expect(carriedColors(["crimson"], server, google)).toEqual(["11"]);
    expect(carriedColors(["11"], google, google)).toEqual(["11"]);
    expect(carriedColors(["11"], google, outlook("Team"))).toEqual([]);
  });

  it("keeps categories the other account has as well", () => {
    expect(
      carriedColors(["Team", "Mine"], outlook("Team", "Mine"), outlook("Team")),
    ).toEqual(["Team"]);
    expect(carriedColors(["Team"], outlook("Team"), google)).toEqual([]);
  });
});

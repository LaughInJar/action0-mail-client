import type {
  Birthday,
  ContactFields,
  LeftOut,
  PostalAddress,
  SingleField,
} from "../../core/contacts";
import type { WritableBook } from "../../data/contacts";
import type { I18n } from "../../i18n/context";

/** A postal address as lines ("Hauptplatz 3", "8010 Graz", …). */
export function addressLines(address: PostalAddress): string[] {
  return [
    address.street,
    [address.postalCode, address.city].filter(Boolean).join(" "),
    address.region,
    address.country,
  ]
    .map((line) => line.trim())
    .filter(Boolean);
}

/** A birthday in the locale's words ("14 March 1988", "2 July"). */
export function formatBirthday(birthday: Birthday, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    ...(birthday.year === undefined ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(
    new Date(Date.UTC(birthday.year ?? 2000, birthday.month - 1, birthday.day)),
  );
}

/** "Contacts" or "work@example.com · Suppliers", as needed to tell books apart. */
export function bookLabel(
  entry: WritableBook,
  books: readonly WritableBook[],
): string {
  const ofSource = books.filter((other) => other.source === entry.source);
  const sources = new Set(books.map((other) => other.source.key));
  if (sources.size === 1) return entry.book.name;
  return ofSource.length > 1
    ? `${entry.source.label} · ${entry.book.name}`
    : entry.source.label;
}

/** Values an account has no room for, as a list ("anna@x, the groups"). */
export function leftOutText(leftOut: readonly LeftOut[], t: I18n): string {
  const c = t.contacts;
  return [
    ...new Set(
      leftOut.map(({ field, value }) =>
        field === "birthday"
          ? c.withoutYear
          : field === "groups"
            ? c.noGroups
            : value,
      ),
    ),
  ].join(", ");
}

/** What a single value is called ("Company"). */
export function fieldName(field: SingleField, t: I18n): string {
  const c = t.contacts;
  const names: Record<SingleField, string> = {
    given: c.firstName,
    middle: c.middleName,
    family: c.lastName,
    nickname: c.nickname,
    company: c.company,
    title: c.jobTitle,
    department: c.department,
    birthday: c.birthday,
    notes: c.notes,
  };
  return names[field];
}

/** A single value as text ("empty" without one; long notes cut). */
export function fieldText(
  fields: ContactFields,
  field: SingleField,
  t: I18n,
): string {
  const { name, organization, birthday } = fields;
  const values: Record<SingleField, string> = {
    ...name,
    ...organization,
    nickname: fields.nickname,
    notes: fields.notes,
    birthday: birthday ? formatBirthday(birthday, t.locale) : "",
  };
  const value = values[field].trim();
  if (!value) return t.contacts.nothing;
  return value.length > 80 ? `${value.slice(0, 80)}…` : value;
}

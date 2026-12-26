/**
 * Files of iCalendar events (`ATTACH`): inside the event as base64, or links,
 * to a server's own store of them (RFC 8607) or anywhere else.
 */
import type {
  DraftFile,
  EventAttachment,
  FileChanges,
} from "../../core/calendar";
import { decodeBase64Url, encodeBase64 } from "../../lib/base64url";
import {
  absent,
  type Ical,
  type IcalComponent,
  type IcalProperty,
} from "./icalendar";

/** Names of the file name's parameter: RFC 8607's, and what programs used before. */
const NAME_PARAMETERS = [
  "filename",
  "x-filename",
  "x-label",
  "x-apple-filename",
  "x-oracle-filename",
];

/** New files, encoded for {@link changeAttachments}, by their id in the editor. */
export type EncodedFiles = ReadonlyMap<string, string>;

/** Encodes new files (reading them takes time, changing an event doesn't). */
export async function encodeFiles(
  files: readonly DraftFile[],
): Promise<EncodedFiles> {
  const encoded = new Map<string, string>();
  for (const { id, content } of files)
    if (content)
      encoded.set(
        id,
        encodeBase64(new Uint8Array(await content.arrayBuffer())),
      );
  return encoded;
}

const parameter = (property: IcalProperty, name: string): string =>
  String(absent(property.getParameter(name)) ?? "").trim();

/** The base64 of a file inside the event; undefined for links. */
function dataOf(property: IcalProperty): string | undefined {
  const value: unknown = property.getFirstValue();
  if (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    typeof value.value === "string"
  )
    return value.value;
  return undefined;
}

/** The web address of a linked file (nothing else is ever opened). */
function linkOf(property: IcalProperty): string | undefined {
  const value: unknown = property.getFirstValue();
  return typeof value === "string" && /^https?:\/\//i.test(value)
    ? value
    : undefined;
}

function lastSegment(url: string): string {
  try {
    const { pathname, host } = new URL(url);
    return decodeURIComponent(pathname.split("/").at(-1) ?? "") || host;
  } catch {
    return url;
  }
}

/** One attachment, unless there's nothing action0 could open. */
function attachmentOf(property: IcalProperty): EventAttachment | undefined {
  const name = NAME_PARAMETERS.map((key) => parameter(property, key)).find(
    Boolean,
  );
  const mimeType = parameter(property, "fmttype").toLowerCase();
  const data = dataOf(property);
  if (data !== undefined) {
    const size = Math.floor((data.replace(/[\s=]/g, "").length * 3) / 4);
    return {
      // Files inside events have no id: this is stable while they're the same.
      id: `data:${name ?? ""}:${String(data.length)}:${data.slice(0, 24)}:${data.slice(-24)}`,
      name: name ?? "attachment",
      mimeType: mimeType || "application/octet-stream",
      size,
    };
  }
  const url = linkOf(property);
  if (url === undefined) return undefined;
  const size = Number(parameter(property, "size"));
  return {
    id: url,
    name: name ?? lastSegment(url),
    mimeType,
    ...(size > 0 ? { size } : {}),
    url,
  };
}

/** The files of a VEVENT. */
export function attachmentsOf(component: IcalComponent): EventAttachment[] {
  return component
    .getAllProperties("attach")
    .flatMap((property) => attachmentOf(property) ?? []);
}

/** The bytes of a file inside a VEVENT. */
export function attachmentData(
  component: IcalComponent,
  id: string,
): Blob | undefined {
  for (const property of component.getAllProperties("attach")) {
    const data = dataOf(property);
    const found = data === undefined ? undefined : attachmentOf(property);
    if (data !== undefined && found?.id === id)
      return new Blob([decodeBase64Url(data)], { type: found.mimeType });
  }
  return undefined;
}

/** Adds files to a VEVENT and takes others off; the rest stays as it is. */
export function changeAttachments(
  ICAL: Ical,
  vevent: IcalComponent,
  { added, removed }: FileChanges,
  encoded: EncodedFiles,
): void {
  for (const property of vevent.getAllProperties("attach")) {
    const id = attachmentOf(property)?.id;
    if (id !== undefined && removed.includes(id))
      vevent.removeProperty(property);
  }
  for (const { id, name, mimeType } of added) {
    const data = encoded.get(id);
    if (data === undefined) continue;
    const property = new ICAL.Property("attach");
    property.resetType("binary");
    property.setValue(ICAL.Binary.fromString(data));
    property.setParameter("encoding", "BASE64");
    property.setParameter("fmttype", mimeType || "application/octet-stream");
    property.setParameter("filename", name);
    vevent.addProperty(property);
  }
}

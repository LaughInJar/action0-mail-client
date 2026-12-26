/**
 * Files action0 puts into the user's Google Drive to attach them to calendar
 * events: Google's events can only have files that are in Drive.
 */
import type { ScopedSession } from "../../auth/types";
import type { DraftFile, FileProblem } from "../../core/calendar";
import { isMailError, MailError } from "../../core/errors";
import type { GmailHttp } from "./http";

/** Base URL of the Google Drive API. */
export const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/";

/** Where files are uploaded. */
export const DRIVE_UPLOAD_URL =
  "https://www.googleapis.com/upload/drive/v3/files";

/**
 * Access to files action0 creates itself, nothing else in Drive. Asked for
 * the first time a file is attached to an event.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Marks action0's folder (visible to action0 only), whatever it's called now. */
const FOLDER_MARK = { key: "action0", value: "attachments" } as const;
const FOLDER_TYPE = "application/vnd.google-apps.folder";

const enc = encodeURIComponent;

/** The fields of a Drive file that action0 reads. */
export interface DriveFile {
  readonly id: string;
  readonly name?: string;
  readonly mimeType?: string;
  /** Opens the file in Drive. */
  readonly webViewLink?: string;
}

interface DrivePermission {
  readonly id: string;
  readonly emailAddress?: string;
}

/** What {@link GoogleDrive.share} did with one file. */
export interface Shared {
  /** Permissions that are new (ids). */
  readonly permissions: readonly string[];
  /** Guests Drive refused. */
  readonly refused: readonly string[];
}

/** Drive's refusals with a reason the interface can explain. */
function driveError(error: unknown): unknown {
  if (!isMailError(error) || error.status !== 403) return error;
  const text = `${error.message} ${JSON.stringify(error.cause ?? "")}`;
  if (
    /has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(
      text,
    )
  )
    return new MailError(
      "unavailable",
      "The Google Drive API isn't enabled in the Google Cloud project.",
      { status: 403, cause: error, reason: "driveApiDisabled" },
    );
  if (/insufficient.*scope|insufficientPermissions/i.test(text))
    return accessNeeded(error);
  return error;
}

function accessNeeded(cause?: unknown): MailError {
  return new MailError(
    "unavailable",
    "Google Drive access isn't allowed yet.",
    {
      reason: "driveAccessNeeded",
      ...(cause === undefined ? {} : { cause }),
    },
  );
}

/** The user's Drive, as far as `drive.file` reaches: files action0 created. */
export class GoogleDrive {
  readonly #http: GmailHttp;
  readonly #session: ScopedSession;
  #folder: Promise<string> | undefined;

  /**
   * @param http Client for {@link DRIVE_API_BASE}.
   * @param session The account's session, for {@link DRIVE_SCOPE}.
   */
  constructor(http: GmailHttp, session: ScopedSession) {
    this.#http = http;
    this.#session = session;
  }

  /** Files can be uploaded and shared. */
  get allowed(): boolean {
    return this.#session.hasScopes([DRIVE_SCOPE]);
  }

  /** Asks for {@link DRIVE_SCOPE} (a popup): call it from a click. */
  readonly requestAccess = (): Promise<void> =>
    this.#session.requestScopes([DRIVE_SCOPE]);

  /** Uploads a new file into action0's folder. */
  async upload(file: DraftFile, signal?: AbortSignal): Promise<DriveFile> {
    if (!this.allowed) throw accessNeeded();
    const { content } = file;
    if (!content)
      throw new MailError("provider", `No content for "${file.name}".`, {
        reason: "noContent",
        params: { name: file.name },
      });
    const create = async () => {
      const type = file.mimeType || "application/octet-stream";
      const endpoint = new URL(DRIVE_UPLOAD_URL);
      endpoint.searchParams.set("fields", "id,name,mimeType,webViewLink");
      return this.#http.uploadFile<DriveFile>(
        endpoint,
        {
          name: file.name,
          mimeType: type,
          parents: [await this.#inFolder(signal)],
        },
        content,
        type,
        signal,
      );
    };
    try {
      try {
        return await create();
      } catch (error) {
        // The folder was deleted for good meanwhile.
        if (!isMailError(error, "not-found")) throw error;
        this.#folder = undefined;
        return await create();
      }
    } catch (error) {
      throw driveError(error);
    }
  }

  /**
   * Lets `guests` read a file, without a mail from Drive. Those who can open
   * it already are left as they are. Drive takes changes to one file only
   * one after the other. Never rejects: whoever it doesn't work for is
   * `refused` (no Google account, sharing outside the company forbidden, a
   * file action0 didn't create).
   */
  async share(
    fileId: string,
    guests: readonly string[],
    signal?: AbortSignal,
  ): Promise<Shared> {
    const path = `files/${enc(fileId)}/permissions`;
    const permissions: string[] = [];
    const refused: string[] = [];
    if (guests.length === 0) return { permissions, refused };
    if (!this.allowed) return { permissions, refused: guests };
    let known: ReadonlySet<string | undefined>;
    try {
      const page = await this.#http.get<{
        readonly permissions?: readonly DrivePermission[];
      }>(
        path,
        { fields: "permissions(id,emailAddress)", pageSize: 100 },
        signal,
      );
      known = new Set(
        page.permissions?.map(({ emailAddress }) =>
          emailAddress?.toLowerCase(),
        ),
      );
    } catch {
      return { permissions, refused: guests };
    }
    for (const guest of guests) {
      if (known.has(guest.toLowerCase())) continue;
      try {
        const created = await this.#http.post<DrivePermission>(
          `${path}?sendNotificationEmail=false&fields=id`,
          { type: "user", role: "reader", emailAddress: guest },
          signal,
        );
        permissions.push(created.id);
      } catch {
        refused.push(guest);
      }
    }
    return { permissions, refused };
  }

  /** Takes read access away again. */
  async unshare(
    fileId: string,
    permissions: readonly string[],
    signal?: AbortSignal,
  ): Promise<void> {
    for (const permission of permissions)
      await this.#http.delete(
        `files/${enc(fileId)}/permissions/${enc(permission)}`,
        signal,
      );
  }

  /** Moves a file into Drive's trash. */
  async trash(fileId: string, signal?: AbortSignal): Promise<void> {
    await this.#http.patch(
      `files/${enc(fileId)}?fields=id`,
      { trashed: true },
      signal,
    );
  }

  /** action0's folder, found by its mark or created. */
  #inFolder(signal: AbortSignal | undefined): Promise<string> {
    const folder = (this.#folder ??= this.#findFolder(signal));
    folder.catch(() => {
      if (this.#folder === folder) this.#folder = undefined;
    });
    return folder;
  }

  async #findFolder(signal: AbortSignal | undefined): Promise<string> {
    const { key, value } = FOLDER_MARK;
    const found = await this.#http.get<{
      readonly files?: readonly DriveFile[];
    }>(
      "files",
      {
        q: `mimeType = '${FOLDER_TYPE}' and trashed = false and appProperties has { key='${key}' and value='${value}' }`,
        fields: "files(id)",
        pageSize: 1,
      },
      signal,
    );
    const existing = found.files?.[0];
    if (existing) return existing.id;
    const created = await this.#http.post<DriveFile>(
      "files?fields=id",
      {
        name: "action0",
        mimeType: FOLDER_TYPE,
        appProperties: { [key]: value },
      },
      signal,
      { retry: false },
    );
    return created.id;
  }
}

/** Tells about guests who couldn't be given access to a file. */
export function notShared(
  file: { readonly name: string; readonly url: string },
  { refused }: Shared,
): FileProblem | undefined {
  return refused.length > 0
    ? { kind: "notShared", ...file, guests: refused }
    : undefined;
}

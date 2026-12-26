import { isMailServerError } from "../../accounts/mailServer";
import { MailError } from "../../core/errors";
import {
  NO_ACTIONS,
  NO_CONDITIONS,
  asFilterId,
  type AutoReply,
  type FilterAction,
  type FilterCapabilities,
  type FilterCondition,
  type FilterConditions,
  type FilterId,
  type FilterProvider,
  type FilterServerSettings,
  type FilterSetup,
  type FilterSpec,
  type MailFilter,
} from "../../core/filters";
import type { Mailbox } from "../../core/model";
import { toMailError } from "../imap/mappers";
import type { SieveBridge, SieveScript } from "./bridge";
import {
  SieveSyntaxError,
  autoReplyOf,
  filterChunks,
  folderName,
  insertFilter,
  parseScript,
  removeFilter,
  reorderFilters,
  replaceFilter,
  ruleOf,
  ruleText,
  setVacation,
  showsAs,
  toggledFilter,
  vacationOf,
  vacationText,
  withRequires,
  writeScript,
  type FilterChunk,
  type SieveDocument,
  type SieveRule,
} from "./script";

/** Options of {@link SieveFilterProvider}. */
export interface SieveFilterProviderOptions {
  readonly bridge: SieveBridge;
  /** The mail server account, `imap:<address>`. */
  readonly key: string;
  /** The mail server's host, for messages. */
  readonly service: string;
  /** The account's From addresses (the automatic reply answers mail to them). */
  readonly addresses: () => Promise<readonly string[]>;
  /** The account's folders (IMAP ids, `f:<path>`), for the Trash folder. */
  readonly mailboxes: () => Promise<readonly Mailbox[]>;
}

/**
 * Most forwarding addresses per rule: Dovecot's `sieve_max_redirects`
 * defaults to 4.
 */
const MAX_FORWARD = 4;

/** What the server's Sieve extensions allow. */
export function sieveCapabilities(
  extensions: readonly string[],
  hasTrash: boolean,
): FilterCapabilities {
  const has = new Set(extensions.map((e) => e.toLowerCase()));
  const conditions: FilterCondition[] = [
    "from",
    "to",
    "subject",
    ...(has.has("body") ? (["words", "notWords"] as const) : []),
    ...(has.has("mime") ? (["hasAttachment"] as const) : []),
    "size",
  ];
  const actions: FilterAction[] = [
    ...(has.has("fileinto") ? (["moveTo"] as const) : []),
    ...(has.has("imap4flags") ? (["markRead", "star"] as const) : []),
    ...(has.has("copy") ? (["forwardTo"] as const) : []),
    ...(has.has("fileinto") && hasTrash ? (["trash"] as const) : []),
    "stop",
  ];
  return {
    conditions,
    actions,
    names: true,
    toggle: true,
    order: true,
    phrases: false,
    ...(has.has("copy") ? { forward: "any" as const } : {}),
    maxForward: has.has("copy") ? MAX_FORWARD : 0,
    scope: "inbox",
    ...(has.has("vacation")
      ? {
          autoReply: {
            subject: true,
            html: false,
            schedule: has.has("date") && has.has("relational"),
            contactsOnly: false,
            outside: false,
          },
        }
      : {}),
  };
}

let idsMade = 0;
/** A new id, never used before in this run: ids live only as long as the app. */
const newId = (): FilterId => {
  idsMade += 1;
  return asFilterId(`rule-${idsMade}`);
};

/** A rule as it was last seen, and its id. */
interface KnownRule {
  readonly id: FilterId;
  /** Its text, with LF line ends (servers may store either). */
  readonly text: string;
}

/** How many rules are remembered as they were before a change. */
const MAX_EARLIER = 50;

const textOf = (chunk: FilterChunk) => chunk.text.replace(/\r\n/g, "\n");

/** A script, and the ids of its rules in order. */
interface Identified {
  readonly document: SieveDocument;
  readonly ids: readonly FilterId[];
}

function toFilter(chunk: FilterChunk, id: FilterId): MailFilter {
  if (chunk.kind === "custom")
    return {
      id,
      ...(chunk.name ? { name: chunk.name } : {}),
      enabled: chunk.enabled,
      conditions: NO_CONDITIONS,
      actions: NO_ACTIONS,
      more: false,
      custom: chunk.code,
    };
  const { rule } = chunk;
  return {
    id,
    ...(rule.name ? { name: rule.name } : {}),
    enabled: rule.enabled,
    conditions: rule.conditions,
    actions: rule.actions,
    more: rule.extras.length > 0,
  };
}

/** Words for a search: bare, or quoted when they have spaces (quotes can't be searched). */
function searchValue(value: string): string {
  const clean = value.replace(/"/g, "").trim();
  return /[\s:{}]/.test(clean) || clean.startsWith("-") ? `"${clean}"` : clean;
}

/**
 * Filters kept in a Sieve script on the mail server (ManageSieve, the
 * apps only). Rules are read and written in the active script, in place:
 * see `script.ts`. Every change reads the script first and writes it only
 * if the server still has that text, so changes made elsewhere meanwhile
 * aren't lost (`filtersChanged`).
 *
 * Sieve rules have no ids, so the provider gives them some and follows
 * each rule by its text: an id stays with its rule when action0 switches,
 * edits or moves it, and is gone once the rule was changed elsewhere, so
 * a stale id never edits another rule.
 */
export class SieveFilterProvider implements FilterProvider {
  readonly #options: SieveFilterProviderOptions;
  /** The rules as last read or written, in order. */
  #known: readonly KnownRule[] = [];
  /**
   * Rules as they were before action0 edited or deleted them, newest last:
   * putting one back (undo) writes it as it was, not anew.
   */
  #earlier: readonly { readonly id: FilterId; readonly rule: SieveRule }[] = [];
  /** Reads and changes run one after the other, so ids and script match. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: SieveFilterProviderOptions) {
    this.#options = options;
  }

  readonly filterServer: FilterServerSettings = {
    current: async () => {
      const { bridge, key } = this.#options;
      try {
        const known = await bridge.known(key);
        return known
          ? { host: known.host, port: known.port, chosen: known.chosen }
          : undefined;
      } catch (error) {
        throw this.#error(error);
      }
    },
    choose: async (server) => {
      const { bridge, key } = this.#options;
      try {
        await bridge.setServer(
          key,
          server ? { host: server.host, port: server.port } : null,
        );
      } catch (error) {
        throw this.#error(error);
      }
    },
  };

  async load(signal?: AbortSignal): Promise<FilterSetup> {
    const { bridge, key, service } = this.#options;
    try {
      await bridge.find(key);
    } catch (error) {
      if (isMailServerError(error) && error.kind === "notFound")
        throw new MailError("unavailable", error.message, {
          cause: error,
          reason: "noFilterServer",
          params: { service },
        });
      throw this.#error(error);
    }
    signal?.throwIfAborted();
    return this.#inTurn(async () => {
      const { script, document, trash } = await this.#read();
      const ids = this.#identify(document);
      return {
        capabilities: sieveCapabilities(script.extensions, trash !== undefined),
        filters: filterChunks(document).map((chunk, at) =>
          toFilter(chunk, ids[at] ?? newId()),
        ),
        autoReply: autoReplyOf(document),
      };
    });
  }

  async autoReply(signal?: AbortSignal): Promise<AutoReply | undefined> {
    const { bridge, key } = this.#options;
    const known = await bridge.known(key).catch((error: unknown) => {
      throw this.#error(error);
    });
    if (!known) return undefined;
    signal?.throwIfAborted();
    const script = await this.#script();
    try {
      return autoReplyOf(parseScript(script.script));
    } catch (error) {
      if (error instanceof SieveSyntaxError) return undefined;
      throw error;
    }
  }

  async create(
    spec: FilterSpec,
    position?: number,
    signal?: AbortSignal,
  ): Promise<MailFilter> {
    const id = newId();
    const next = await this.#change(signal, ({ document, ids }, trash) => {
      // A deleted rule that comes back. (Undo isn't offered for one with
      // actions action0 doesn't show, so those never come back with it.)
      const deleted = this.#earlier.findLast(
        (earlier) =>
          !ids.includes(earlier.id) &&
          earlier.rule.extras.length === 0 &&
          showsAs(spec, earlier.rule),
      )?.rule;
      const { text, needs } = ruleText(ruleOf(spec, deleted), document.eol, {
        trash,
      });
      const at = Math.min(Math.max(0, position ?? ids.length), ids.length);
      return {
        document: withRequires(insertFilter(document, at, text), needs),
        ids: [...ids.slice(0, at), id, ...ids.slice(at)],
      };
    });
    return this.#filter(next, id);
  }

  async update(
    id: FilterId,
    spec: FilterSpec,
    signal?: AbortSignal,
  ): Promise<MailFilter> {
    const next = await this.#change(signal, ({ document, ids }, trash) => {
      const at = this.#locate(ids, id);
      const chunk = filterChunks(document)[at];
      if (chunk?.kind !== "rule")
        throw new MailError(
          "provider",
          "This rule is written in Sieve code action0 can’t show; it can only be switched on or off or deleted.",
        );
      const before = this.#earlier.findLast(
        (earlier) => earlier.id === id && showsAs(spec, earlier.rule),
      )?.rule;
      this.#keepEarlier(id, chunk.rule);
      const rule = ruleOf(spec, before ?? chunk.rule);
      const { text, needs } = ruleText(rule, document.eol, { trash });
      return {
        document: withRequires(replaceFilter(document, at, text), needs),
        ids,
      };
    });
    return this.#filter(next, id);
  }

  async setEnabled(
    id: FilterId,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.#change(signal, ({ document, ids }) => {
      const at = this.#locate(ids, id);
      const chunk = filterChunks(document)[at];
      if (!chunk) throw this.#changed();
      const text = toggledFilter(chunk, enabled, document.eol);
      if (text === undefined)
        throw new MailError(
          "provider",
          "This rule was switched off without its condition (if false), so it can’t be switched on again here.",
        );
      return { document: replaceFilter(document, at, text), ids };
    });
  }

  async reorder(ids: readonly FilterId[], signal?: AbortSignal): Promise<void> {
    await this.#change(signal, ({ document, ids: before }) => {
      const order = ids.map((id) => this.#locate(before, id));
      if (order.length !== before.length || new Set(ids).size !== ids.length)
        throw this.#changed();
      return { document: reorderFilters(document, order), ids };
    });
  }

  async remove(id: FilterId, signal?: AbortSignal): Promise<void> {
    await this.#change(signal, ({ document, ids }) => {
      const at = this.#locate(ids, id);
      const chunk = filterChunks(document)[at];
      if (chunk?.kind === "rule") this.#keepEarlier(id, chunk.rule);
      return {
        document: removeFilter(document, at),
        ids: ids.filter((other) => other !== id),
      };
    });
  }

  async setAutoReply(reply: AutoReply, signal?: AbortSignal): Promise<void> {
    const addresses = await this.#options.addresses();
    await this.#change(signal, ({ document, ids }, _trash, extensions) => {
      const capabilities = sieveCapabilities(extensions, false).autoReply;
      if (!capabilities)
        throw new MailError(
          "unavailable",
          "This mail server can’t send automatic replies (Sieve vacation).",
        );
      const old = vacationOf(document);
      if (!old && !reply.enabled) return { document, ids };
      const vacation = {
        ...(old?.name ? { name: old.name } : {}),
        enabled: reply.enabled,
        ...(capabilities.schedule && reply.start !== undefined
          ? { start: reply.start }
          : {}),
        ...(capabilities.schedule && reply.end !== undefined
          ? { end: reply.end }
          : {}),
        subject: reply.subject,
        text: reply.text,
        ...(old?.days === undefined ? {} : { days: old.days }),
        keep: old?.keep ?? [],
      };
      const { text, needs } = vacationText(vacation, addresses, document.eol);
      return {
        document: withRequires(setVacation(document, text, vacation), needs),
        ids,
      };
    });
  }

  searchOf(conditions: FilterConditions): string {
    const terms: string[] = [];
    // `{a b}`: any of them.
    const anyOf = (prefix: string, values: readonly string[]) => {
      const each = values.map((value) => `${prefix}${searchValue(value)}`);
      if (each.length > 0)
        terms.push(each.length > 1 ? `{${each.join(" ")}}` : (each[0] ?? ""));
    };
    anyOf("from:", conditions.from);
    anyOf("to:", conditions.to);
    anyOf("subject:", conditions.subject);
    anyOf("", conditions.words);
    for (const notWord of conditions.notWords)
      terms.push(`-${searchValue(notWord)}`);
    if (conditions.size)
      terms.push(
        `${conditions.size.compare === "larger" ? "larger" : "smaller"}:${conditions.size.bytes}`,
      );
    return terms.join(" ");
  }

  /** Runs `task` once the ones before it are done. */
  #inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** The ids of a script's rules: known ones by their text, new ones for others. */
  #identify(document: SieveDocument): readonly FilterId[] {
    const left = [...this.#known];
    const chunks = filterChunks(document);
    const ids = chunks.map((chunk) => {
      const at = left.findIndex(({ text }) => text === textOf(chunk));
      const [known] = at === -1 ? [] : left.splice(at, 1);
      return known?.id ?? newId();
    });
    this.#remember(chunks, ids);
    return ids;
  }

  #remember(chunks: readonly FilterChunk[], ids: readonly FilterId[]): void {
    this.#known = chunks.flatMap((chunk, at) => {
      const id = ids[at];
      return id === undefined ? [] : [{ id, text: textOf(chunk) }];
    });
  }

  #keepEarlier(id: FilterId, rule: SieveRule): void {
    this.#earlier = [...this.#earlier, { id, rule }].slice(-MAX_EARLIER);
  }

  /** The position of the filter `id` names, or `filtersChanged`. */
  #locate(ids: readonly FilterId[], id: FilterId): number {
    const position = ids.indexOf(id);
    if (position === -1) throw this.#changed();
    return position;
  }

  /** The filter with this id in a script just written. */
  #filter({ document, ids }: Identified, id: FilterId): MailFilter {
    const chunk = filterChunks(document)[ids.indexOf(id)];
    if (!chunk) throw this.#changed();
    return toFilter(chunk, id);
  }

  /**
   * Reads the script, changes it and writes it if nobody else did
   * meanwhile. `change` also says which id each rule has then.
   */
  #change(
    signal: AbortSignal | undefined,
    change: (
      script: Identified,
      trash: string | undefined,
      extensions: readonly string[],
    ) => Identified,
  ): Promise<Identified> {
    return this.#inTurn(async () => {
      const { script, document, trash } = await this.#read();
      const next = change(
        { document, ids: this.#identify(document) },
        trash,
        script.extensions,
      );
      signal?.throwIfAborted();
      const text = writeScript(next.document);
      const written = parseScript(text, trash === undefined ? {} : { trash });
      const chunks = filterChunks(written);
      // Never written unless every rule is one again, in the order meant.
      if (chunks.length !== next.ids.length) throw this.#changed();
      if (text !== script.script)
        try {
          await this.#options.bridge.write(this.#options.key, {
            name: script.name ?? "action0",
            script: text,
            expected: script.script,
            activate: script.name === undefined,
          });
        } catch (error) {
          throw this.#error(error);
        }
      this.#remember(chunks, next.ids);
      return { document: written, ids: next.ids };
    });
  }

  async #read(): Promise<{
    script: SieveScript;
    document: SieveDocument;
    trash: string | undefined;
  }> {
    const [script, trash] = await Promise.all([this.#script(), this.#trash()]);
    try {
      return {
        script,
        document: parseScript(
          script.script,
          trash === undefined ? {} : { trash },
        ),
        trash,
      };
    } catch (error) {
      if (error instanceof SieveSyntaxError)
        throw new MailError(
          "provider",
          `action0 can’t read the filter script on ${this.#options.service} (${error.message}).`,
          { cause: error },
        );
      throw error;
    }
  }

  async #script(): Promise<SieveScript> {
    try {
      return await this.#options.bridge.read(this.#options.key);
    } catch (error) {
      throw this.#error(error);
    }
  }

  async #trash(): Promise<string | undefined> {
    const mailboxes = await this.#options.mailboxes();
    const trash = mailboxes.find((mailbox) => mailbox.role === "trash");
    return trash ? folderName(trash.id) : undefined;
  }

  #changed(): MailError {
    return new MailError(
      "provider",
      "The filters were changed somewhere else meanwhile.",
      { reason: "filtersChanged" },
    );
  }

  #error(error: unknown): unknown {
    return toMailError(error, { service: this.#options.service });
  }
}

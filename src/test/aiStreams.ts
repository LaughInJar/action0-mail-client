/** Streaming answers for AI tests: bodies that arrive piece by piece. */

/** A body that delivers these pieces one after another; after the first one it waits for `hold`. */
export function streamOf(
  pieces: readonly string[],
  hold?: Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    async pull(controller) {
      if (index === 1) await hold;
      const piece = pieces[index++];
      if (piece === undefined) controller.close();
      else controller.enqueue(encoder.encode(piece));
    },
  });
}

/** An event with a name (`event:` line), for {@link sseResponse}. */
export class NamedEvent {
  readonly event: string;
  readonly data: unknown;

  constructor(event: string, data: unknown) {
    this.event = event;
    this.data = data;
  }
}

/**
 * A `text/event-stream` answer with these events' data (JSON unless it's
 * text); `split` delivers it in small pieces, as networks do; `hold`
 * holds back everything after the first event.
 */
export function sseResponse(
  events: readonly unknown[],
  {
    split = false,
    hold,
  }: {
    readonly split?: boolean;
    readonly hold?: Promise<void> | undefined;
  } = {},
): Response {
  const lines = events.map((event) => {
    const named = event instanceof NamedEvent ? event : undefined;
    const data = named ? named.data : event;
    const line = typeof data === "string" ? data : JSON.stringify(data);
    return `${named ? `event: ${named.event}\n` : ""}data: ${line}\n\n`;
  });
  const text = lines.join("");
  const pieces = split
    ? (text.match(/[\s\S]{1,7}/g) ?? [])
    : hold
      ? lines
      : [text];
  return new Response(streamOf(pieces, hold), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** Everything an async iterable yields, joined. */
export async function collect(pieces: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const piece of pieces) text += piece;
  return text;
}

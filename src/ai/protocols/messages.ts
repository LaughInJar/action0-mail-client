/** Anthropic's Messages API (Claude). */
import { serviceBaseUrl } from "../kinds";
import { sseEvents } from "../sse";
import {
  brokeOff,
  call,
  endedEarly,
  isRecord,
  json,
  parseEvent,
  streamError,
  streamOf,
  type Protocol,
} from "./common";

/**
 * The API version, and Anthropic's consent to calls straight from a
 * browser (the web app has no server to make them).
 */
const HEADERS = {
  "anthropic-version": "2023-06-01",
  "anthropic-dangerous-direct-browser-access": "true",
};

/**
 * The API needs a limit. It's only that: what isn't written isn't paid for,
 * and the thinking of newer models counts towards it, so it's generous.
 */
const MAX_TOKENS = 64_000;
/** For models that don't say how much they can write. */
const DEFAULT_TOKENS = 32_000;

export const messagesProtocol: Protocol = {
  models: async (send, service, signal) => {
    const response = await call(
      send,
      {
        url: `${serviceBaseUrl(service)}/models?limit=1000`,
        method: "GET",
        headers: HEADERS,
      },
      signal,
    );
    const body = await json(response);
    const data = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    return data.filter(isRecord).flatMap((model) =>
      typeof model.id === "string"
        ? [
            {
              id: model.id,
              name:
                typeof model.display_name === "string"
                  ? model.display_name
                  : model.id,
              ...(typeof model.max_tokens === "number" && model.max_tokens > 0
                ? { maxOutput: model.max_tokens }
                : {}),
            },
          ]
        : [],
    );
  },

  async *write(send, service, request, signal) {
    const response = await call(
      send,
      {
        url: `${serviceBaseUrl(service)}/messages`,
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          max_tokens: Math.min(request.maxOutput ?? DEFAULT_TOKENS, MAX_TOKENS),
          system: request.instructions,
          messages: request.turns.map((turn) => ({
            role: turn.role,
            content: turn.text,
          })),
          stream: true,
        }),
      },
      signal,
    );
    let reason: unknown;
    for await (const event of sseEvents(streamOf(response))) {
      const data = parseEvent(event.data);
      if (!isRecord(data)) continue;
      if (data.type === "error") throw streamError(data);
      if (data.type === "message_stop") {
        if (
          reason === "max_tokens" ||
          reason === "model_context_window_exceeded"
        )
          throw endedEarly("cutOff");
        if (reason === "refusal") throw endedEarly("refused");
        return;
      }
      const delta = data.delta;
      if (data.type === "message_delta" && isRecord(delta))
        reason = delta.stop_reason ?? reason;
      if (
        data.type === "content_block_delta" &&
        isRecord(delta) &&
        delta.type === "text_delta" &&
        typeof delta.text === "string"
      )
        yield delta.text;
    }
    throw brokeOff();
  },
};

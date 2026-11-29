import { EmptyReplyError } from "./errors.ts";
import { describeModel, type ModelConfig } from "./config.ts";
import type { ChatRequest, Message, Reply, ToolCall, Transport, Usage } from "./transport.ts";

/** Short, whitespace-collapsed excerpt of an endpoint's answer for an error line. */
function snippet(text: string, limit = 300): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function usageFrom(value: unknown): Usage | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const input = row.prompt_tokens;
  const output = row.completion_tokens;
  if (typeof input !== "number" || typeof output !== "number") return null;
  const details = row.prompt_tokens_details;
  const cacheRead =
    typeof details === "object" && details !== null && typeof (details as Record<string, unknown>).cached_tokens === "number"
      ? ((details as Record<string, unknown>).cached_tokens as number)
      : 0;
  return { input, output, cacheRead };
}

function parseArguments(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Kept rather than dropped: the tool layer refuses it as a shape error and the
    // lesson journal shows what the model actually sent.
    return { __unparsable: text };
  }
}

function toolCallsFrom(message: Record<string, unknown>): ToolCall[] {
  const raw = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return raw.flatMap((item) => {
    const call = (item ?? {}) as Record<string, unknown>;
    const fn = (call.function ?? {}) as Record<string, unknown>;
    if (typeof call.id !== "string" || typeof fn.name !== "string") return [];
    const args = typeof fn.arguments === "string" ? parseArguments(fn.arguments) : (fn.arguments ?? {});
    return [{ id: call.id, name: fn.name, args }];
  });
}

/** Wire form of our messages: plain, with tool calls, or a tool's answer. */
export function wireMessages(messages: readonly Message[]): Record<string, unknown>[] {
  return messages.map((message) =>
    message.role === "tool"
      ? { role: "tool", tool_call_id: message.toolCallId, content: message.content }
      : {
          role: message.role,
          content: message.content,
          ...(message.toolCalls === undefined
            ? {}
            : {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                })),
              }),
        },
  );
}

function replyFrom(payload: unknown, asked: string): Reply {
  const root = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = (first?.message ?? {}) as Record<string, unknown>;
  const content = typeof message.content === "string" ? message.content : "";
  // A reasoning-channel endpoint can hand back an empty content with the
  // answer sitting in `reasoning`; on the non-stream path the caller wants
  // the final text either way, so take it rather than throw the call away.
  const text = content !== "" ? content : typeof message.reasoning === "string" ? message.reasoning : "";
  const toolCalls = toolCallsFrom(message);
  if (choices.length === 0 || (text === "" && toolCalls.length === 0)) {
    throw new EmptyReplyError(`модель ${asked} не вернула ни текста, ни вызова: ${snippet(JSON.stringify(payload))}`);
  }
  return {
    text,
    toolCalls,
    usage: usageFrom(root.usage),
    stop: typeof first?.finish_reason === "string" ? first.finish_reason : null,
    model: typeof root.model === "string" ? root.model : null,
  };
}

/** Body for one request; stream flips the endpoint into chunked answers. */
function requestBody(request: ChatRequest, config: ModelConfig, stream: boolean): string {
  return JSON.stringify({
    model: request.model ?? config.model,
    messages: wireMessages(request.messages),
    ...(request.tools === undefined || request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
          tool_choice: "auto",
        }),
    stream,
    // include_usage is an extension, not every OpenAI-compatible endpoint has it;
    // LLM_STREAM_USAGE=0 turns it off for those that answer 400 to the field.
    ...(stream && config.streamUsage !== false ? { stream_options: { include_usage: true } } : {}),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    // vLLM extension: per-request chat template flags. The baseline endpoint
    // is vLLM (README); strict proxies that 400 on the field answer with
    // thinking on, and the reasoning fallback above still reads the text.
    // LLM_KEEP_THINKING=1 drops the field entirely for such proxies.
    ...((request.noThinking === true || config.noThinking === true) && config.keepThinking !== true
      ? { chat_template_kwargs: { enable_thinking: false } }
      : {}),
  });
}

/** What a stream has accumulated: text, calls keyed by their index, and the end marks. */
type StreamState = {
  text: string;
  calls: Map<number, { id: string; name: string; args: string }>;
  usage: Usage | null;
  stop: string | null;
  model: string | null;
  /** Lines the stream sent that no one could read — noise, counted, never swallowed blind. */
  noise: number;
  /** Where the last tool_call piece belonged; endpoints may omit index on continuations. */
  lastIndex: number;
};

/**
 * One chunk of a streamed answer: text deltas, tool-call pieces keyed by their
 * index (the endpoint splits a call across chunks), finish_reason, usage.
 * Says whether this chunk declared the end (finish_reason).
 */
function feedChunk(chunk: Record<string, unknown>, held: StreamState): { delta: string; done: boolean } {
  let delta = "";
  let done = false;
  if (typeof chunk.model === "string") held.model = chunk.model;
  const usage = usageFrom(chunk.usage);
  if (usage !== null) held.usage = usage;
  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  if (!first) return { delta: "", done };
  if (typeof first.finish_reason === "string") {
    held.stop = first.finish_reason;
    done = true;
  }
  const piece = (first.delta ?? {}) as Record<string, unknown>;
  if (typeof piece.content === "string" && piece.content !== "") {
    held.text += piece.content;
    delta = piece.content;
  }
  const calls = Array.isArray(piece.tool_calls) ? piece.tool_calls : [];
  for (const item of calls) {
    const call = (item ?? {}) as Record<string, unknown>;
    // A piece without index continues the call we were stitching, not a new one.
    // shortcut: an endpoint that never sends index and interleaves two calls
    // would stitch them into one; live vLLM sends index in every chunk — revisit
    // when a different provider shows up.
    const index =
      typeof call.index === "number" ? call.index : held.lastIndex >= 0 ? held.lastIndex : held.calls.size;
    held.lastIndex = index;
    const fn = (call.function ?? {}) as Record<string, unknown>;
    const held_call = held.calls.get(index) ?? { id: "", name: "", args: "" };
    if (typeof call.id === "string") held_call.id = call.id;
    if (typeof fn.name === "string") held_call.name = fn.name;
    if (typeof fn.arguments === "string") held_call.args += fn.arguments;
    held.calls.set(index, held_call);
  }
  return { delta, done };
}

function assembledReply(held: StreamState, asked: string): Reply {
  const toolCalls: ToolCall[] = [...held.calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([, call]) =>
      call.id === "" || call.name === "" ? [] : [{ id: call.id, name: call.name, args: parseArguments(call.args) }],
    );
  if (held.text === "" && toolCalls.length === 0) {
    throw new EmptyReplyError(`модель ${asked} не вернула ни текста, ни вызова (стрим пуст)`);
  }
  return { text: held.text, toolCalls, usage: held.usage, stop: held.stop, model: held.model, noise: held.noise };
}

function heldState(): StreamState {
  return {
    text: "",
    calls: new Map<number, { id: string; name: string; args: string }>(),
    usage: null,
    stop: null,
    model: null,
    noise: 0,
    lastIndex: -1,
  };
}

/** Parse an SSE byte stream of OpenAI-style chunks, handing text deltas over. */
async function readSse(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<{ held: StreamState; done: boolean }> {
  const held = heldState();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  const consume = (line: string): boolean => {
    if (!line.startsWith("data:")) return false;
    const data = line.slice(5).trimStart();
    if (data === "[DONE]") {
      done = true;
      return true;
    }
    try {
      const chunk = JSON.parse(data) as Record<string, unknown>;
      const fed = feedChunk(chunk, held);
      if (fed.delta !== "") onDelta(fed.delta);
      if (fed.done) done = true;
    } catch {
      // Noise from a proxy is not a reason to kill a lesson — but it is counted,
      // so a stream that dies reads as «cut, N unreadable lines», not silence.
      held.noise += 1;
    }
    return false;
  };

  for (;;) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    const { done: ended, value } = await reader.read();
    if (ended) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf("\n");
    while (cut >= 0) {
      const line = buffer.slice(0, cut).replace(/\r$/, "");
      buffer = buffer.slice(cut + 1);
      if (consume(line)) {
        await reader.cancel().catch(() => undefined);
        return { held, done };
      }
      cut = buffer.indexOf("\n");
    }
  }
  return { held, done };
}

/**
 * Talks to any OpenAI-compatible chat endpoint (vLLM, llama.cpp, cloud).
 * Failures name the endpoint and the status: an unexplained hang or a bare
 * "fetch failed" is how a lesson dies without anyone learning why.
 */
export function openAiCompatible(config: ModelConfig): Transport {
  const where = describeModel(config);
  const label = `${where.model} @ ${where.endpoint}`;

  const open = async (request: ChatRequest, stream: boolean): Promise<Response> => {
    const signals = [AbortSignal.timeout(config.timeoutMs)];
    if (request.signal) signals.push(request.signal);
    try {
      return await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(config.apiKey === undefined ? {} : { authorization: `Bearer ${config.apiKey}` }),
        },
        body: requestBody(request, config, stream),
        signal: AbortSignal.any(signals),
      });
    } catch (cause) {
      const name = cause instanceof Error || cause instanceof DOMException ? cause.name : "";
      const reason =
        name === "TimeoutError"
          ? `нет ответа за ${config.timeoutMs} мс`
          : name === "AbortError"
            ? "запрос остановлен по команде"
            : "эндпоинт не отвечает";
      throw new Error(`${reason}: ${label}`, { cause });
    }
  };

  return {
    label,
    async chat(request: ChatRequest): Promise<Reply> {
      const response = await open(request, false);
      const body = await response.text();
      if (!response.ok) throw new Error(`модель ответила ${response.status}: ${snippet(body)}`);

      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new Error(`модель вернула не JSON (${response.status}): ${snippet(body)}`);
      }
      return replyFrom(payload, request.model ?? config.model);
    },

    async chatStream(request: ChatRequest, onDelta: (text: string) => void): Promise<Reply> {
      const response = await open(request, true);
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`модель ответила ${response.status}: ${snippet(body)}`);
      }
      if (response.body === null) throw new Error(`модель открыла ответ без тела: ${label}`);
      const stream = await readSse(response.body, onDelta, request.signal ?? new AbortController().signal);
      if (request.signal?.aborted === true) throw new Error(`запрос остановлен по команде: ${label}`, { cause: new Error("abort") });
      // A stream that stops without [DONE] or finish_reason died on the way, it
      // did not end: half an answer must never be recorded as a whole one.
      if (!stream.done) {
        throw new Error(
          `модель оборвала ответ без конца: ${label}${stream.held.noise > 0 ? ` (битых строк: ${stream.held.noise})` : ""}`,
        );
      }
      return assembledReply(stream.held, request.model ?? config.model);
    },
  };
}

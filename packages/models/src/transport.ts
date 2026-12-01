/** One message on the wire. `content` stays a string: structure is our framing, not the model's. */
export type Message = { role: "system" | "user" | "assistant"; content: string; toolCalls?: ToolCall[] };

export type ToolCall = { id: string; name: string; args: unknown };

export type Usage = { input: number; output: number };

export type Stop = "stop" | "length" | "aborted" | "unknown";

/** A scripted answer for tests: any field of a Reply may be overridden. */
export type ScriptedReply = Partial<Reply>;

export type Reply = {
  text: string;
  /** Chain-of-thought the endpoint returned aside from the answer (vLLM
   * reasoning_content). Displayed collapsed; never feeds back into the model. */
  reasoning?: string;
  toolCalls: ToolCall[];
  usage: Usage | null;
  stop: Stop;
  model: string | null;
};

export type ChatRequest = {
  messages: readonly Message[];
  tools?: readonly unknown[];
  /** «Думать сколько»:Transport decides how to say it to the endpoint, or refuses the level. */
  thinking?: "off" | "low" | "medium" | "high";
  timeoutMs?: number;
  signal?: AbortSignal;
};

/**
 * One endpoint behind one name. `label` names the endpoint on screen — every
 * number the app shows later (tokens, cost) says which transport it came from.
 */
export type Transport = {
  readonly label: string;
  /** What goes outside, in words the settings screen can show as it is. */
  describe(): { endpoint: string; model: string; keyPresent: boolean };
  chat(request: ChatRequest): Promise<Reply>;
};

export class ModelTimeoutError extends Error {}
export class EmptyReplyError extends Error {}

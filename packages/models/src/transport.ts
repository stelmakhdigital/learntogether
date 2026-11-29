export type Role = "system" | "user" | "assistant" | "tool";

/** One tool call the model asked for. `args` is whatever it sent: data, not types. */
export type ToolCall = { id: string; name: string; args: unknown };

/** A tool offered to the model, described in the JSON Schema the endpoint expects. */
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type Message =
  | { role: "system" | "user" | "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** Token counts as the endpoint reported them. Nothing here is estimated. */
export type Usage = { input: number; output: number; cacheRead: number };

export type Reply = {
  text: string;
  /** Empty when the model only talked. A call the model asked for is never lost. */
  toolCalls: ToolCall[];
  usage: Usage | null;
  stop: string | null;
  /** What the endpoint answered for the model; may differ from what we asked for. */
  model: string | null;
  /** Lines the stream sent that no one could read; absent on the non-stream path. */
  noise?: number;
};

export type ChatRequest = {
  messages: Message[];
  /** Override the configured model for this call (probes, cheap side tasks). */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Offered to the model with this request; the server still checks everything on arrival. */
  tools?: ToolSpec[];
  /**
   * Ask a reasoning-channel endpoint to answer directly, without the thinking
   * channel. Grading is a shape task — monologue is budget spent for nothing.
   */
  noThinking?: boolean;
  signal?: AbortSignal;
};

export type Transport = {
  /** Shown to the user wherever we say who answered. */
  readonly label: string;
  chat(request: ChatRequest): Promise<Reply>;
  /**
   * Optional streaming chat: text deltas arrive as they are produced, the
   * promise resolves with the assembled reply (tool calls stitched by index).
   * On abort the deltas already handed over are all anyone keeps — see runTurn.
   */
  chatStream?(request: ChatRequest, onDelta: (text: string) => void): Promise<Reply>;
};

export const DEFAULT_TIMEOUT_MS = 120_000;

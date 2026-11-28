export type Role = "system" | "user" | "assistant";

export type Message = { role: Role; content: string };

/** Token counts as the endpoint reported them. Nothing here is estimated. */
export type Usage = { input: number; output: number; cacheRead: number };

export type Reply = {
  text: string;
  usage: Usage | null;
  stop: string | null;
  /** What the endpoint answered for the model; may differ from what we asked for. */
  model: string | null;
};

export type ChatRequest = {
  messages: Message[];
  /** Override the configured model for this call (probes, cheap side tasks). */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
};

export type Transport = {
  /** Shown to the user wherever we say who answered. */
  readonly label: string;
  chat(request: ChatRequest): Promise<Reply>;
};

export const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * What a screen shows is a state, never an absence of markup. `stale` keeps the
 * last good rows when a refresh fails, so a network hiccup cannot erase a
 * library that is actually still on disk.
 */
export type Load<T> =
  | { status: "idle" }
  | { status: "loading"; stale: T[] | null }
  | { status: "ready"; items: T[] }
  | { status: "error"; message: string; stale: T[] | null };

export type LoadKind = "idle" | "loading" | "empty" | "ready" | "error" | "stale";

function staleOf<T>(previous: Load<T> | undefined): T[] | null {
  if (previous === undefined) return null;
  if (previous.status === "ready") return previous.items;
  if (previous.status === "idle") return null;
  return previous.stale;
}

export function begin<T>(previous?: Load<T>): Load<T> {
  return { status: "loading", stale: staleOf(previous) };
}

export function loaded<T>(items: T[]): Load<T> {
  return { status: "ready", items };
}

export function failed<T>(message: string, previous?: Load<T>): Load<T> {
  return { status: "error", message, stale: staleOf(previous) };
}

/** One word for what the user is looking at, including "empty but known". */
export function kindOf<T>(state: Load<T>): LoadKind {
  switch (state.status) {
    case "idle":
      return "idle";
    case "loading":
      return state.stale === null ? "loading" : "stale";
    case "ready":
      return state.items.length === 0 ? "empty" : "ready";
    case "error":
      return state.stale === null ? "error" : "stale";
  }
}

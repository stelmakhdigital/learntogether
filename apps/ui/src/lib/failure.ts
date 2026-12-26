import { ApiError } from "../api.ts";
import type { ScreenState } from "../State.tsx";

/** Which of the contract's states a failure belongs to. Loaders used to keep a
 * boolean and hand `<StateScreen state="error">` to every failure — the state
 * machine has five states precisely because offline and a rejected key are not
 * the same news (docs: пусто / загрузка / ошибка / офлайн). */
export type FailureState = Exclude<ScreenState, "loading" | "empty">;

export function failureKind(error: unknown): FailureState {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  if (error instanceof ApiError) return error.status === 401 ? "auth" : "error";
  // fetch throws TypeError when the request never got an answer at all
  if (error instanceof TypeError) return "offline";
  return "error";
}

/** A stopped turn is not a failed one. `abort()` throws a DOMException named
 * "AbortError" in the browser and a plainer "signal is aborted without reason"
 * in undici; both mean the same human act — someone pressed «Стоп» — and the
 * feed already carries the quiet truth about it. Showing a red line here calls
 * an intention a breakdown (M-06: the raw engine sentence after a deliberate
 * stop). */
export function isAbort(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { name?: unknown; message?: unknown };
  if (e.name === "AbortError") return true;
  const message = typeof e.message === "string" ? e.message : "";
  return /aborted|abort\(\)/i.test(message);
}

/** Words for a failure, chosen by what actually happened.
 *
 * Eleven call sites used to put `error.message` on the screen: a person on a
 * sleeping laptop read "Failed to fetch" in the middle of a Russian interface,
 * and offline looked exactly like a broken server — the one difference the
 * contract insists on keeping (docs: пусто / загрузка / ошибка / офлайн).
 * A 4xx keeps the server's own sentence: it is about the form, and rewriting
 * it into "could not load" would throw away the only useful part.
 */
export function failureText(error: unknown, t: (key: string) => string): string {
  // пустая строка — «ничего не случилось»: вызывающий рисует своё слово
  if (isAbort(error)) return "";
  const kind = failureKind(error);
  if (kind !== "error") return t(`state.${kind}`);
  /* A refusal about the form (4xx) keeps the server's own sentence: it is the only
     part that says what was missing. A 5xx says less rather than leaking internals. */
  if (error instanceof ApiError) return error.status < 500 ? error.message : t("state.error");
  return error instanceof Error && error.message !== "" ? error.message : t("state.error");
}

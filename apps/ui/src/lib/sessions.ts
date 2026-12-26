// The reviews ledger is not a lesson: the server names it, and we compare
// against that name. Data, not screen text — hence the marker on the line.
export const REVIEWS_TITLE = "повторения"; // i18n-ignore

import type { SessionRow } from "../api.ts";

/** Экранные слова берутся из словаря: единицу времени называет язык интерфейса,
 * а не латиница «на все языки сразу» (шаблон: «16 ч», а не «16h»). */
type Translate = (key: string, vars?: Record<string, string>) => string;

/** Sidebar filters are pure: search by title (case-insensitive), waiting
 * first — a lesson that asks an answer should not hide under newer noise. */
export type SideFilter = "all" | "waiting" | "practice";

export function filterSessions(
  sessions: readonly SessionRow[],
  query: string,
  filter: SideFilter,
): SessionRow[] {
  const q = query.trim().toLowerCase();
  // The reviews log is a ledger, not a lesson: its home is the reviews tab.
  const kept = sessions.filter(
    (s) =>
      s.title !== REVIEWS_TITLE &&
      (filter === "all" || (filter === "waiting" ? s.waiting === 1 : s.kind === "practice")) &&
      (q === "" || s.title.toLowerCase().includes(q)),
  );
  return kept.sort((a, b) => b.waiting - a.waiting);
}

/** Compact "last activity" label: 5 мин / 3 ч / 4 дн — та же мера, что в
 * шаблоне, и единица из словаря, а не латинская буква посреди русской строки. */
export function formatWhen(iso: string, nowMs: number, t: Translate): string {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000));
  if (minutes < 60) return t("when.m", { n: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("when.h", { n: String(hours) });
  return t("when.d", { n: String(Math.floor(hours / 24)) });
}

/** What a data screen shows while it waits, fails, or holds rows. */
/* The reason is the state itself: the banner says t("state." + reason), so a new
 * reason only needs the string in the dictionary, not another branch here. */
export type ScreenReason = "offline" | "auth" | "error";

export type Screen =
  | { kind: "loading" }
  | { kind: "error"; reason: ScreenReason }
  | { kind: "ready"; sessions: SessionRow[]; stale?: ScreenReason };

/** The list refreshes on a tick. With rows already on screen the refresh runs
 * behind them: flipping to «loading» would unmount the composer and steal the
 * caret mid-sentence, which the learner feels as the field resetting. */
export function startLoad(current: Screen): Screen {
  return current.kind === "ready" ? current : { kind: "loading" };
}

/** A failed refresh over retained rows stays a note on top of them. The error
 * neither hides under the data nor erases what the learner was reading. */
export function loadFailed(current: Screen, reason: ScreenReason): Screen {
  return current.kind === "ready" ? { ...current, stale: reason } : { kind: "error", reason };
}

export const REVIEWS_TITLE = "повторения";

import type { SessionRow } from "../api.ts";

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

/** Compact "last activity" label: 5m / 3h / 4d — units are latin on purpose,
 * they read the same in both UI languages and keep the i18n gate clean. */
export function formatWhen(iso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

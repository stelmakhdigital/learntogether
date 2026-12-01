export const REVIEWS_TITLE = "повторения";

import type { SessionRow } from "../api.ts";

/** Sidebar filters are pure: search by title (case-insensitive), waiting
 * first — a lesson that asks an answer should not hide under newer noise. */
export type SideFilter = "all" | "waiting";

export function filterSessions(
  sessions: readonly SessionRow[],
  query: string,
  filter: SideFilter,
): SessionRow[] {
  const q = query.trim().toLowerCase();
  // The reviews log is a ledger, not a lesson: its home is the reviews tab.
  const kept = sessions.filter(
    (s) => s.title !== REVIEWS_TITLE && (filter === "all" || s.waiting === 1) && (q === "" || s.title.toLowerCase().includes(q)),
  );
  return kept.sort((a, b) => b.waiting - a.waiting);
}

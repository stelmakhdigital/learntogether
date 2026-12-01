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
  const kept = sessions.filter(
    (s) => (filter === "all" || s.waiting === 1) && (q === "" || s.title.toLowerCase().includes(q)),
  );
  return kept.sort((a, b) => b.waiting - a.waiting);
}

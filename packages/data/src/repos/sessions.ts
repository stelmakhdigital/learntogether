import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../db.ts";
import { grantCapabilities } from "./phases.ts";

export type Session = { id: string; title: string; phase: string; created_at: string };

const COLUMNS = "id, title, phase, created_at";

export function createSession(
  db: Db,
  input: { title: string; id?: string; now?: Clock },
): Session {
  const title = input.title.trim();
  if (title === "") throw new Error("уроку нужно название: пустую строку нечем опознать");
  const session: Session = {
    id: input.id ?? newId("ses"),
    title,
    phase: "start",
    created_at: (input.now ?? systemClock)().toISOString(),
  };
  db.transaction(() => {
    db.prepare(`insert into session (${COLUMNS}) values (@id, @title, @phase, @created_at)`).run(session);
    // The lesson starts with what the start phase is allowed to do; only a
    // phase transition changes that set.
    grantCapabilities(db, session.id, input.now);
  })();
  return session;
}

export function listSessions(db: Db): Session[] {
  return db.prepare(`select ${COLUMNS} from session order by created_at desc, id`).all() as Session[];
}

export function getSession(db: Db, id: string): Session | null {
  return (db.prepare(`select ${COLUMNS} from session where id = ?`).get(id) as Session | undefined) ?? null;
}

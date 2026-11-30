import {
  capabilitiesFor,
  nextPhase,
  PHASES,
  systemClock,
  type Capability,
  type Clock,
  type Phase,
  type PhaseDenial,
  type PhaseFacts,
} from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { appendEvent } from "./events.ts";

/**
 * What a refusal means in practice. The model gets this text with the code, so
 * service work is never silent: a denied tool call says what would make it fit.
 */
export const DENIAL_HINT: Record<PhaseDenial, string> = {
  unknown_phase: "фаза вне списка start/probing/planned/teaching/closing/done",
  phase_not_allowed: "вперёд можно на одну фазу с выполненным условием; назад — свободно",
  goal_missing: "нужна цель с критерием: goal_set(aim, ready_when)",
  plan_too_thin: "узлов плана должно быть не меньше трёх: plan_add(title, why, ready_when)",
  no_open_step: "откройте шаг для узла плана: step_open(plan_node_id)",
  steps_incomplete: "примите не меньше половины шагов: step_accept",
  check_open: "закройте открытую проверку ответом и вердиктом",
  self_explanation_missing:
    "нужно финальное самообъяснение: приносит его сам ученик — полем reasoning в ответе на проверку («как я рассуждал»); отдельного инструмента для него нет",
};

export function currentPhase(db: Db, sessionId: string): Phase {
  const row = db.prepare("select phase from session where id = ?").get(sessionId) as { phase: string } | undefined;
  if (!row) throw new RefusedError("session_missing", `урока ${sessionId} нет`);
  if (!(PHASES as readonly string[]).includes(row.phase)) {
    throw new RefusedError("unknown_phase", `фаза «${row.phase}» не из списка`);
  }
  return row.phase as Phase;
}

/** The facts M-01 decides on, read from the lesson's own records. */
export function phaseFacts(db: Db, sessionId: string): PhaseFacts {
  const count = (sql: string) => (db.prepare(sql).get(sessionId) as { n: number }).n;
  return {
    goalSet: count("select count(*) as n from goal where session_id = ?") > 0,
    planNodes: count("select count(*) as n from plan_node where session_id = ?"),
    acceptedSteps: count("select count(*) as n from step where session_id = ? and status = 'accepted'"),
    openSteps: count("select count(*) as n from step where session_id = ? and status = 'open'"),
    openChecks: count(`select count(*) as n from "check" where session_id = ? and closed_at is null`),
    selfExplained: count("select count(*) as n from event where session_id = ? and type = 'self_explanation'") > 0,
  };
}

/** Capabilities the lesson currently holds, as recorded by phase transitions. */
export function capabilities(db: Db, sessionId: string): Capability[] {
  const rows = db
    .prepare("select capability from session_capability where session_id = ? order by capability")
    .all(sessionId) as { capability: string }[];
  return rows.map((row) => row.capability as Capability);
}

export function hasCapability(db: Db, sessionId: string, capability: Capability): boolean {
  return (
    db.prepare("select 1 from session_capability where session_id = ? and capability = ?").get(sessionId, capability) !== undefined
  );
}

/**
 * Records the capabilities of the lesson's current phase, replacing what it
 * held before. The set comes from the domain, so no caller chooses it, and
 * going back takes away what the earlier phase never had.
 */
export function grantCapabilities(db: Db, sessionId: string, now?: Clock): readonly Capability[] {
  const phase = currentPhase(db, sessionId);
  const granted = capabilitiesFor(phase);
  const at = (now ?? systemClock)().toISOString();

  db.transaction(() => {
    db.prepare("delete from session_capability where session_id = ?").run(sessionId);
    const insert = db.prepare("insert into session_capability (session_id, capability, granted_at) values (?, ?, ?)");
    for (const capability of granted) insert.run(sessionId, capability, at);
  })();

  return granted;
}

/** M-01: the phase moves only here, and only where the domain allows it. */
export function transitionPhase(
  db: Db,
  input: { sessionId: string; to: Phase; reason: string; now?: Clock },
): { phase: Phase; from: Phase; capabilities: readonly Capability[] } {
  if (input.reason.trim() === "") {
    throw new RefusedError("phase_reason_missing", "смена фазы обязана называть, почему она сменилась");
  }

  return db.transaction(() => {
    const from = currentPhase(db, input.sessionId);
    const check = nextPhase(from, input.to, phaseFacts(db, input.sessionId));
    if (!check.ok) throw new RefusedError(check.code, DENIAL_HINT[check.code]);

    db.prepare("update session set phase = ? where id = ?").run(input.to, input.sessionId);
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "phase",
      actor: "server",
      payload: { from, to: input.to, reason: input.reason.trim() },
      ...(input.now ? { now: input.now } : {}),
    });
    return { from, phase: input.to, capabilities: grantCapabilities(db, input.sessionId, input.now) };
  })();
}

/** What the learner said at the end of the lesson (M-11); the check itself is the server's. */
export function recordSelfExplanation(
  db: Db,
  input: { sessionId: string; text: string; now?: Clock },
): void {
  if (input.text.trim() === "") throw new RefusedError("self_explanation_missing", "самообъяснение не может быть пустым");
  appendEvent(db, {
    sessionId: input.sessionId,
    type: "self_explanation",
    actor: "learner",
    payload: { text: input.text.trim() },
    ...(input.now ? { now: input.now } : {}),
  });
}

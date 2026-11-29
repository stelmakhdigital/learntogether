import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { optionOrder } from "@lth/domain";
import {
  acceptStep,
  addPlanNode,
  claimsOf,
  createSession,
  getClaim,
  getContradiction,
  heldClaims,
  listEvents,
  migrate,
  openCheck,
  openContradictions,
  openDb,
  openStep,
  recordAnswer,
  recordClaim,
  RefusedError,
  resolveContradiction,
  openContradiction,
  type Db,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return { db, sessionId: createSession(db, { title: "Энтропия" }).id };
}

/** A step driven to an accepted state, the only soil a claim can grow from. */
function acceptedStep(db: Db, sessionId: string, title: string): string {
  const node = addPlanNode(db, { sessionId, title, why: "зачем", readyWhen: "как" });
  const step = openStep(db, { sessionId, planNodeId: node.id });
  const { check } = openCheck(db, {
    sessionId,
    stepId: step.id,
    kind: "choice",
    stem: "Что не убывает?",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(0), confidence: 80 });
  acceptStep(db, { sessionId, stepId: step.id });
  return step.id;
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

test("M-08 a claim is born from an accepted step and keeps its supports", () => {
  const { db, sessionId } = lesson();
  const stepId = acceptedStep(db, sessionId, "что считается беспорядком");

  const root = recordClaim(db, { sessionId, text: "энтропия мера беспорядка", isRoot: true, originStepId: stepId });
  assert.equal(root.is_root, 1);
  assert.deepEqual(root.depends_on, []);
  assert.equal(root.contradicted, false);

  const second = acceptedStep(db, sessionId, "почему не убывает");
  const child = recordClaim(db, {
    sessionId,
    text: "в замкнутой системе энтропия не убывает",
    dependsOn: [root.id, root.id],
    originStepId: second,
  });
  assert.deepEqual(child.depends_on, [root.id], "дубль опоры не удваивается");
  assert.deepEqual(
    claimsOf(db, sessionId).map((claim) => claim.text),
    ["энтропия мера беспорядка", "в замкнутой системе энтропия не убывает"],
  );
  assert.equal(listEvents(db, sessionId).filter((row) => row.type === "claim").length, 2);
});

test("M-08 a claim cannot lean on nothing, or a root on something", () => {
  const { db, sessionId } = lesson();
  const stepId = acceptedStep(db, sessionId, "узел");

  assert.equal(code(() => recordClaim(db, { sessionId, text: "утверждение", originStepId: stepId })), "claim_needs_support");
  assert.equal(
    code(() => recordClaim(db, { sessionId, text: "утверждение", isRoot: true, dependsOn: ["clm_нет"], originStepId: stepId })),
    "root_has_dependencies",
  );
  assert.equal(
    code(() => recordClaim(db, { sessionId, text: "  ", isRoot: true, originStepId: stepId })),
    "claim_text_missing",
  );
});

test("M-08 a support has to be in the graph already", () => {
  const { db, sessionId } = lesson();
  const past = createSession(db, { title: "Прошлый урок" }).id;
  const foreign = recordClaim(db, {
    sessionId: past,
    text: "прошлое утверждение",
    isRoot: true,
    originStepId: acceptedStep(db, past, "прошлый узел"),
  });
  const stepId = acceptedStep(db, sessionId, "узел");

  // Узел прошлого урока в графе есть — на него опираться можно: знание растёт
  // между уроками, а не начинается с чистого листа.
  const ok = recordClaim(db, { sessionId, text: "наше утверждение", dependsOn: [foreign.id], originStepId: stepId });
  assert.deepEqual(ok.depends_on, [foreign.id]);

  // Другой шаг: шаг, уже породивший узел, отвергается раньше — он не порождает второй.
  const otherStep = acceptedStep(db, sessionId, "ещё узел");
  assert.equal(
    code(() => recordClaim(db, { sessionId, text: "ещё", dependsOn: ["clm_нет"], originStepId: stepId })),
    "claim_duplicate_step",
  );
  assert.equal(
    code(() => recordClaim(db, { sessionId, text: "ещё", dependsOn: ["clm_нет"], originStepId: otherStep })),
    "dependency_not_accepted",
  );
});

test("M-08 a step gives birth once, and the base repeats itself no better", () => {
  const { db, sessionId } = lesson();
  const stepId = acceptedStep(db, sessionId, "узел");
  recordClaim(db, { sessionId, text: "первое", isRoot: true, originStepId: stepId });

  assert.equal(
    code(() => recordClaim(db, { sessionId, text: "второе", isRoot: true, originStepId: stepId })),
    "claim_duplicate_step",
  );
  assert.throws(
    () =>
      db
        .prepare("insert into claim (id, session_id, origin_step_id, text, is_root, created_at) values ('clm_forced',?,?,'обход',1,'2026-01-01T00:00:00Z')")
        .run(sessionId, stepId),
    /UNIQUE constraint failed: claim.origin_step_id/,
  );
});

test("M-08 a claim cannot come from a step that is not accepted", () => {
  const { db, sessionId } = lesson();
  const node = addPlanNode(db, { sessionId, title: "узел", why: "зачем", readyWhen: "как" });
  const open = openStep(db, { sessionId, planNodeId: node.id });

  assert.equal(code(() => recordClaim(db, { sessionId, text: "утверждение", isRoot: true, originStepId: open.id })), "claim_needs_accepted_step");
  assert.equal(code(() => recordClaim(db, { sessionId, text: "утверждение", isRoot: true, originStepId: "stp_нет" })), "step_missing");
});

test("M-09 a contradiction needs evidence and two different nodes", () => {
  const { db, sessionId } = lesson();
  const first = recordClaim(db, { sessionId, text: "энтропия всегда растёт", isRoot: true, originStepId: acceptedStep(db, sessionId, "a") });
  const second = recordClaim(db, { sessionId, text: "энтропия может убывать", isRoot: true, originStepId: acceptedStep(db, sessionId, "b") });

  assert.equal(
    code(() => openContradiction(db, { sessionId, claimId: first.id, againstClaimId: second.id, evidence: "  " })),
    "contradiction_needs_evidence",
  );
  assert.equal(
    code(() => openContradiction(db, { sessionId, claimId: first.id, againstClaimId: first.id, evidence: "есть" })),
    "contradiction_same_claim",
  );
  assert.equal(
    code(() => openContradiction(db, { sessionId, claimId: first.id, againstClaimId: "clm_нет", evidence: "есть" })),
    "claim_missing",
  );
  assert.deepEqual(openContradictions(db, sessionId), []);
});

test("M-09 a contradicted node stops counting as held until the clash is closed", () => {
  const { db, sessionId } = lesson();
  const first = recordClaim(db, { sessionId, text: "энтропия всегда растёт", isRoot: true, originStepId: acceptedStep(db, sessionId, "a") });
  const second = recordClaim(db, { sessionId, text: "в замкнутой не убывает", dependsOn: [first.id], originStepId: acceptedStep(db, sessionId, "b") });
  const third = recordClaim(db, { sessionId, text: "побочный узел", dependsOn: [first.id], originStepId: acceptedStep(db, sessionId, "c") });

  assert.equal(heldClaims(db, sessionId).length, 3);
  const clash = openContradiction(db, {
    sessionId,
    claimId: second.id,
    againstClaimId: first.id,
    evidence: "в ответе про открытую чашку энтропия убывает",
  });

  assert.deepEqual(heldClaims(db, sessionId).map((claim) => claim.text), ["побочный узел"]);
  assert.deepEqual(getClaim(db, first.id)!.depends_on, []);
  assert.equal(getClaim(db, first.id)!.contradicted, true);
  assert.equal(getClaim(db, third.id)!.contradicted, false);
  assert.equal(openContradictions(db, sessionId).length, 1);

  assert.equal(code(() => resolveContradiction(db, { id: clash.id, outcome: "как-то" as "kept" })), "contradiction_outcome_unknown");
  const resolved = resolveContradiction(db, { id: clash.id, outcome: "replaced" });
  assert.equal(resolved.outcome, "replaced");
  assert.ok(resolved.resolved_at);
  assert.equal(heldClaims(db, sessionId).length, 3);
  assert.equal(code(() => resolveContradiction(db, { id: clash.id, outcome: "kept" })), "contradiction_resolved");
  assert.equal(getContradiction(db, "ctr_нет"), null);
  assert.deepEqual(
    listEvents(db, sessionId).map((row) => row.type).filter((type) => type.startsWith("contradiction")),
    ["contradiction_opened", "contradiction_resolved"],
  );
});

// ————— Статус «под вопросом» живёт инструментом, не SQL-вставками. —————

function claimsTrio(db: Db, sessionId: string): string[] {
  return [0, 1, 2].map((i) =>
    recordClaim(db, {
      sessionId,
      text: `узел ${i}`,
      isRoot: true,
      originStepId: acceptedStep(db, sessionId, `шаг ${i}`),
    }).id,
  );
}

test("openContradiction puts the doubted node under question — not the challenger", () => {
  const { db, sessionId } = lesson();
  const [a, b] = claimsTrio(db, sessionId);
  openContradiction(db, { sessionId, claimId: b!, againstClaimId: a!, evidence: "в ответах: назвал адиабату изотермой" });
  assert.equal(getClaim(db, a!)!.status, "question", "сомневаются в a — a и носит вопрос");
  assert.equal(getClaim(db, b!)!.status, "ok", "сомневающийся не под вопросом");
});

test("one support snuffs exactly one doubt — the freshest of this lesson", () => {
  const { db, sessionId } = lesson();
  const [a, b, c] = claimsTrio(db, sessionId);
  const d1 = openContradiction(db, { sessionId, claimId: b!, againstClaimId: a!, evidence: "в ответах: спутал с изобарой", now: () => new Date("2026-01-01T00:00:00Z") });
  const d2 = openContradiction(db, { sessionId, claimId: c!, againstClaimId: a!, evidence: "в ответах: отрицает рост", now: () => new Date("2026-01-02T00:00:00Z") });

  const freshClaim = recordClaim(db, {
    sessionId,
    text: "новое опирание на a",
    dependsOn: [a!],
    originStepId: acceptedStep(db, sessionId, "закрепление"),
  });
  assert.deepEqual(freshClaim.depends_on, [a!]);
  assert.equal(getContradiction(db, d2.id)!.resolved_at !== null, true, "погашено самое свежее");
  assert.equal(getContradiction(db, d1.id)!.resolved_at, null, "второе сомнение ждёт своего ответа");
  assert.equal(getClaim(db, a!)!.status, "question", "знак держится, пока есть открытое");
  assert.ok(listEvents(db, sessionId).some((row) => row.type === "contradiction_resolved"), "закрытие — событие, не молчаливый update");

  // Вторая опора гасит следующее сомнение — и только тогда узел снова ok.
  recordClaim(db, {
    sessionId,
    text: "ещё одно опирание на a",
    dependsOn: [a!],
    originStepId: acceptedStep(db, sessionId, "закрепление 2"),
  });
  assert.equal(getContradiction(db, d1.id)!.resolved_at !== null, true);
  assert.equal(getClaim(db, a!)!.status, "ok", "открытых сомнений не осталось");

  // Сомнение в узел, которого новое опирание не касается, остаётся.
  const d3 = openContradiction(db, { sessionId, claimId: b!, againstClaimId: c!, evidence: "в ответах: перепутал b и c" });
  assert.equal(getClaim(db, c!)!.status, "question");
  assert.equal(getContradiction(db, d3.id)!.resolved_at, null);
});

test("a doubt from another lesson is not snuffed by this lesson's support", () => {
  const { db, sessionId: mine } = lesson();
  const other = createSession(db, { title: "Чужой урок" }).id;
  const [a] = claimsTrio(db, mine);
  const their = recordClaim(db, { sessionId: other, text: "их сомнительное", isRoot: true, originStepId: acceptedStep(db, other, "их шаг") });
  openContradiction(db, { sessionId: other, claimId: their.id, againstClaimId: a!, evidence: "их ответ" });

  recordClaim(db, { sessionId: mine, text: "моя опора на a", dependsOn: [a!], originStepId: acceptedStep(db, mine, "моё закрепление") });
  assert.equal(
    (db.prepare("select count(*) as n from contradiction where resolved_at is null").get() as { n: number }).n,
    1,
    "чужое сомнение не растаяло от моей опоры",
  );
  assert.equal(getClaim(db, a!)!.status, "question");
});

test("resolve kept lifts the mark when nothing is open; replaced keeps it", () => {
  const { db, sessionId } = lesson();
  const [a, b, c] = claimsTrio(db, sessionId);
  const d1 = openContradiction(db, { sessionId, claimId: b!, againstClaimId: a!, evidence: "первое" });
  const d2 = openContradiction(db, { sessionId, claimId: c!, againstClaimId: a!, evidence: "второе" });

  resolveContradiction(db, { id: d1.id, outcome: "kept" });
  assert.equal(getClaim(db, a!)!.status, "question", "второе сомнение ещё открыто — знак держим");
  resolveContradiction(db, { id: d2.id, outcome: "kept" });
  assert.equal(getClaim(db, a!)!.status, "ok", "открытых не осталось — kept снял знак");

  // replaced: узел заменён другим — знак остаётся, снять его может только опора.
  const d3 = openContradiction(db, { sessionId, claimId: b!, againstClaimId: a!, evidence: "третье" });
  resolveContradiction(db, { id: d3.id, outcome: "replaced" });
  assert.equal(getClaim(db, a!)!.status, "question", "replaced знак не снимает");
});

test("claim.status outside the domain is refused by the data itself", () => {
  const { db, sessionId } = lesson();
  const [a] = claimsTrio(db, sessionId);
  assert.throws(() => db.prepare("update claim set status = 'как-то' where id = ?").run(a!), /только ok или question/);
});

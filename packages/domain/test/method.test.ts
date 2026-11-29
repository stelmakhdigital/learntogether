import test from "node:test";
import assert from "node:assert/strict";
import {
  CALIBRATION_MIN_CHECKS,
  TURN_LIMITS,
  CAPABILITIES,
  PHASES,
  UNKNOWN_CONFIDENCE,
  calibration,
  capabilitiesFor,
  checkClaimDependencies,
  checkContradiction,
  checkGoal,
  checkPlanNode,
  checkStepAccept,
  graderReason,
  isGraderEcho,
  JUDGE_NOTE_LIMIT,
  limitHit,
  nextPhase,
  optionOrder,
  parseJudgeVerdict,
  reachedHalfOfPlan,
  verdictForChoice,
  type Phase,
  type PhaseFacts,
} from "../src/index.ts";

const empty: PhaseFacts = {
  goalSet: false,
  planNodes: 0,
  acceptedSteps: 0,
  openSteps: 0,
  openChecks: 0,
  selfExplained: false,
};

const withGoal: PhaseFacts = { ...empty, goalSet: true, planNodes: 3 };

/** Code of a refusal, or null when the rule allowed it. */
function denial(result: unknown): string | null {
  const row = result as { ok?: boolean; code?: string };
  return row.ok === false ? String(row.code) : null;
}

test("M-01 forward goes one phase at a time and needs its exit condition", () => {
  assert.deepEqual(nextPhase("start", "probing", empty), { ok: true });
  assert.deepEqual(nextPhase("probing", "teaching", { ...withGoal, openSteps: 1 }), { ok: false, code: "phase_not_allowed" });
  assert.deepEqual(nextPhase("probing", "planned", empty), { ok: false, code: "goal_missing" });
  assert.deepEqual(nextPhase("probing", "planned", { ...empty, goalSet: true, planNodes: 2 }), {
    ok: false,
    code: "plan_too_thin",
  });
  assert.deepEqual(nextPhase("probing", "planned", withGoal), { ok: true });
  assert.deepEqual(nextPhase("planned", "teaching", withGoal), { ok: false, code: "no_open_step" });
  assert.deepEqual(nextPhase("planned", "teaching", { ...withGoal, openSteps: 1 }), { ok: true });
});

test("M-01 closing needs answered checks and half the plan accepted", () => {
  const facts: PhaseFacts = { ...withGoal, openSteps: 1, acceptedSteps: 1 };
  assert.deepEqual(nextPhase("teaching", "closing", { ...facts, openChecks: 1 }), { ok: false, code: "check_open" });
  assert.deepEqual(nextPhase("teaching", "closing", facts), { ok: false, code: "steps_incomplete" });
  assert.deepEqual(nextPhase("teaching", "closing", { ...facts, acceptedSteps: 2 }), { ok: true });
});

test("M-11 done needs the final self-explanation", () => {
  const facts: PhaseFacts = { ...withGoal, acceptedSteps: 3 };
  assert.deepEqual(nextPhase("closing", "done", facts), { ok: false, code: "self_explanation_missing" });
  assert.deepEqual(nextPhase("closing", "done", { ...facts, openChecks: 1 }), { ok: false, code: "check_open" });
  assert.deepEqual(nextPhase("closing", "done", { ...facts, selfExplained: true }), { ok: true });
});

test("M-01 going back is always allowed, standing still and jumping are not", () => {
  assert.deepEqual(nextPhase("teaching", "probing", empty), { ok: true });
  assert.deepEqual(nextPhase("done", "planned", empty), { ok: true });
  assert.deepEqual(nextPhase("teaching", "teaching", empty), { ok: false, code: "phase_not_allowed" });
  assert.deepEqual(nextPhase("start", "closing", empty), { ok: false, code: "phase_not_allowed" });
  assert.deepEqual(nextPhase("start" as Phase, "лунатик" as Phase, empty), { ok: false, code: "unknown_phase" });
});

test("M-01 half of the plan rounds up and an empty plan is not half done", () => {
  assert.equal(reachedHalfOfPlan({ planNodes: 0, acceptedSteps: 5 }), false);
  assert.equal(reachedHalfOfPlan({ planNodes: 1, acceptedSteps: 1 }), true);
  assert.equal(reachedHalfOfPlan({ planNodes: 2, acceptedSteps: 1 }), true);
  assert.equal(reachedHalfOfPlan({ planNodes: 3, acceptedSteps: 1 }), false);
  assert.equal(reachedHalfOfPlan({ planNodes: 3, acceptedSteps: 2 }), true);
});

test("M-07 a plan node without a purpose or a test is refused", () => {
  assert.deepEqual(checkPlanNode({ title: "Второе начало", why: "без него дальше не идёт", readyWhen: "сформулирует сам" }), { ok: true });
  assert.equal(denial(checkPlanNode({ title: "  ", why: "зачем", readyWhen: "как" })), "plan_title_missing");
  assert.equal(denial(checkPlanNode({ title: "Тема", why: "", readyWhen: "как" })), "plan_needs_purpose");
  assert.equal(denial(checkPlanNode({ title: "Тема", why: "зачем", readyWhen: " " })), "plan_needs_ready_when");
  assert.equal(denial(checkGoal({ aim: "разобраться в энтропии", readyWhen: "" })), "goal_needs_ready_when");
  assert.equal(denial(checkGoal({ aim: "", readyWhen: "как" })), "goal_aim_missing");
});

test("M-02 a step is accepted only on a passed server verdict", () => {
  assert.deepEqual(checkStepAccept({ hasCheck: true, verdict: "passed", accepted: false }), { ok: true });
  assert.equal(denial(checkStepAccept({ hasCheck: false, verdict: null, accepted: false })), "step_without_check");
  assert.equal(denial(checkStepAccept({ hasCheck: true, verdict: null, accepted: false })), "check_unanswered");
  assert.equal(denial(checkStepAccept({ hasCheck: true, verdict: "not_yet", accepted: false })), "check_not_passed");
  assert.equal(denial(checkStepAccept({ hasCheck: true, verdict: "passed", accepted: true })), "already_accepted");
});

test("M-08 a claim leans on something or admits it is the root", () => {
  assert.deepEqual(checkClaimDependencies({ dependencies: ["clm_1"], isRoot: false }), { ok: true });
  assert.equal(denial(checkClaimDependencies({ dependencies: [], isRoot: false })), "claim_needs_support");
  assert.equal(denial(checkClaimDependencies({ dependencies: ["clm_1"], isRoot: true })), "root_has_dependencies");
});

test("M-09 a contradiction names its ground and its ending", () => {
  assert.deepEqual(checkContradiction({ evidence: "в двух ответах разный знак" }), { ok: true });
  assert.equal(denial(checkContradiction({ evidence: "" })), "contradiction_needs_evidence");
  assert.equal(
    denial(checkContradiction({ evidence: "есть", outcome: "как-то" as "kept" })),
    "contradiction_outcome_unknown",
  );
});

test("M-04 option order comes from the check id and is stable", () => {
  const first = optionOrder("chk_0f25", 4);
  assert.deepEqual([...first].sort((a, b) => a - b), [0, 1, 2, 3]);
  assert.deepEqual(optionOrder("chk_0f25", 4), first);
  assert.notDeepEqual(optionOrder("chk_0f26", 4), first);
  assert.deepEqual(optionOrder("chk_0f25", 1), [0]);
  assert.deepEqual(optionOrder("chk_0f25", 0), []);
});

test("M-04 the shuffle is a permutation for every id, not only the lucky ones", () => {
  // A signed intermediate in the mixing made `% (i + 1)` negative for about one
  // id in two: the option vanished and another landed on index "-1".
  const ids = ["chk_ae28761a-f0e6-4ae7-a76a-7bba39c248a8", "chk_6e4e25e1-5cdb-40a1-8f89-12af245b0127"];
  for (let i = 0; i < 400; i += 1) ids.push(`chk_${i.toString(36)}`);

  for (const id of ids) {
    for (const count of [1, 2, 3, 4, 5, 8]) {
      const order = optionOrder(id, count);
      assert.equal(order.length, count, `${id}/${count}: длина`);
      assert.deepEqual(
        [...order].sort((a, b) => a - b),
        Array.from({ length: count }, (_, i) => i),
        `${id}/${count}: не перестановка`,
      );
    }
  }
});

test("the phase table says what a phase may do, and done leaves only reading", () => {
  for (const phase of PHASES) {
    for (const capability of capabilitiesFor(phase)) {
      assert.ok((CAPABILITIES as readonly string[]).includes(capability), `${phase}: ${capability} вне списка`);
    }
  }

  assert.deepEqual(capabilitiesFor("done"), ["graph.read"]);
  assert.ok(capabilitiesFor("teaching").includes("step.accept"));
  assert.ok(capabilitiesFor("teaching").includes("check.write"));
  assert.ok(!capabilitiesFor("planned").includes("check.write"), "проверку открывает обучение, не план");
  assert.ok(!capabilitiesFor("teaching").includes("probe.write"), "замер собран до плана");
  assert.ok(capabilitiesFor("closing").includes("lesson.finish"));
  assert.ok(!PHASES.some((phase) => capabilitiesFor(phase).includes("notes.read")), "читка материала — не фаза");
  assert.deepEqual(capabilitiesFor("вчерашняя" as Phase), []);
});

test("M-06 a choice verdict is computed from the key, admitting ignorance is not a pass", () => {
  assert.deepEqual(verdictForChoice(2, 2, false), { status: "passed", reason: "matched" });
  assert.deepEqual(verdictForChoice(2, 0, false), { status: "not_yet", reason: "mismatched:0" });
  assert.deepEqual(verdictForChoice(2, null, false), { status: "not_yet", reason: "no_answer" });
  assert.deepEqual(verdictForChoice(2, 2, true), { status: "not_yet", reason: "unknown_admitted" });
  assert.equal(UNKNOWN_CONFIDENCE, 0);
});

test("M-06 the grader's shape is checked, a not_yet without a reason is refused", () => {
  assert.deepEqual(parseJudgeVerdict({ status: "passed", missing: [] }), { status: "passed", reason: "" });
  assert.deepEqual(parseJudgeVerdict({ status: "not_yet", missing: ["нет units", "нет предела"] }), {
    status: "not_yet",
    reason: "нет units; нет предела",
  });
  assert.equal(denial(parseJudgeVerdict({ status: "not_yet", missing: [] })), "judge_missing_reason");
  assert.equal(denial(parseJudgeVerdict({ status: "может быть" })), "judge_shape");
  assert.equal(denial(parseJudgeVerdict(null)), "judge_shape");
  assert.equal(denial(parseJudgeVerdict("passed")), "judge_shape");
});

test("B1: the grader quoting the reference is cut; the learner's real gap survives", () => {
  const reference = "Энтропия замкнутой системы не убывает: обратимо dS=0, необратимо dS>0";
  // Дословное эхо эталона (с другой регистровой гранью) — вырезается целиком.
  assert.equal(graderReason(["ЭНТРОПИЯ замкнутой системы не убывает"], reference), "reference_item");
  // Настоящий пропуск ученика — своими словами, в эталон не входит — живёт.
  assert.equal(
    graderReason(["не сказано, что система должна быть замкнутой"], reference),
    "не сказано, что система должна быть замкнутой",
  );
  // Смешанный список: эхо выпадает, настоящий пропуск остаётся один.
  assert.equal(
    graderReason(["обратимо dS=0, необратимо dS>0", "нет слова «неубывает»"], reference),
    "нет слова «неубывает»",
  );
  // Длинная записка оценщика режется по границе, а не идёт на экран целиком.
  const long = graderReason(["пропуск ".repeat(80)], reference);
  assert.ok(long.length <= JUDGE_NOTE_LIMIT, `записка не влезла в бюджет: ${long.length}`);
  assert.ok(long.endsWith("…"), "срез обозначен");
});

test("M-10 calibration is Brier over answered checks and stays hidden until it means something", () => {
  const few = calibration(Array.from({ length: CALIBRATION_MIN_CHECKS - 1 }, () => ({ confidence: 100, correct: true })));
  assert.deepEqual(few, { ready: false, checks: 4, needMore: 1 });

  const perfect = calibration(Array.from({ length: 6 }, () => ({ confidence: 100, correct: true })));
  assert.equal(perfect.ready, true);
  assert.equal(perfect.ready && perfect.brier, 0);

  const wrong = calibration(Array.from({ length: 5 }, () => ({ confidence: 100, correct: false })));
  assert.equal(wrong.ready && wrong.brier, 1);

  const mixed = calibration([
    { confidence: 100, correct: true },
    { confidence: 100, correct: false },
    { confidence: 0, correct: true },
    { confidence: 0, correct: false },
    { confidence: 50, correct: true },
  ]);
  assert.equal(mixed.ready && Math.round(mixed.brier * 1000) / 1000, 0.45);

  const outOfRange = calibration([
    { confidence: 150, correct: true },
    { confidence: -20, correct: false },
    { confidence: 100, correct: true },
    { confidence: 0, correct: false },
    { confidence: 100, correct: true },
  ]);
  assert.equal(outOfRange.ready && outOfRange.brier, 0);
});

test("M-13 limits say which one was hit", () => {
  assert.equal(limitHit({ toolCalls: TURN_LIMITS.toolCalls, contextTokens: null }), null);
  assert.equal(limitHit({ toolCalls: TURN_LIMITS.toolCalls + 1, contextTokens: null }), "tool_calls");
  assert.equal(limitHit({ toolCalls: 1, contextTokens: TURN_LIMITS.contextTokens + 1 }), "context");
  assert.equal(limitHit({ toolCalls: 1, contextTokens: TURN_LIMITS.contextTokens }), null);
});

// Золотой набор Sentry (2026-11-29, echo-measure): живые детали Qwen с живых
// уроков + два синтетических эха. Порог предиката выбран по нему, не по вкусу:
// живые ряды обязаны выживать ровно как со старым правилом (средняя доля
// знаков ≥ 71%), синтетика — ловиться целиком.
const GOLDEN: { ref: string; detail: string[]; expect: string }[] = [
  {
    ref: "Нужны три вещи: теплота сама идёт от горячего к холодному; КПД цикла Карно меньше единицы; вечный двигатель второго рода невозможен.",
    detail: ["КПД цикла Карно меньше единицы", "вечный двигатель второго рода невозможен"],
    expect: "reference_item",
  },
  {
    ref: "Деление на n-1 нужно, потому что одна степень свободы уходит на оценку среднего; без неё оценка систематически занижает разброс.",
    detail: [
      "объяснение через потерю степени свободы при оценке среднего",
      "указание на систематическое занижение разброса при делении на n",
    ],
    expect: "объяснение через потерю степени свободы при оценке среднего; указание на систематическое занижение разброса при делении на n",
  },
  {
    ref: "Момент силы равен произведению модуля силы на плечо — кратчайшее расстояние от оси вращения до линии действия силы.",
    detail: [
      "Момент силы равен произведению модуля силы на плечо",
      "Плечо — это кратчайшее расстояние от оси вращения до линии действия силы",
    ],
    expect: "Плечо — это кратчайшее расстояние от оси вращения до линии действия силы",
  },
  {
    ref: "Если систему в равновесии вывести из равновесия, она сместится так, чтобы противодействовать причине изменения: по концентрации, давлению или температуре.",
    detail: [
      "Указание на то, что смещение происходит именно для противодействия причине изменения (а не просто возврату к равновесию)",
      "Перечисление конкретных факторов воздействия: концентрация",
    ],
    expect:
      "Указание на то, что смещение происходит именно для противодействия причине изменения (а не просто возврату к равновесию); Перечисление конкретных факторов воздействия: концентрация",
  },
  {
    ref: "Энтропия не убывает, потому что система переходит в более вероятные макросостояния: обратимо dS=0, необратимо dS>0, статистически беспорядок растёт.",
    detail: [
      "Объяснение через переход в более вероятные макросостояния",
      "Различие между обратимыми (dS=0) и необратимыми (dS>0) процессами",
    ],
    expect:
      "Объяснение через переход в более вероятные макросостояния; Различие между обратимыми (dS=0) и необратимыми (dS>0) процессами",
  },
];

test("golden set: live grader details survive exactly as the old rule left them", () => {
  let kept = 0;
  let total = 0;
  for (const row of GOLDEN) {
    const got = graderReason(row.detail, row.ref);
    assert.equal(got, row.expect, `ряд: ${row.detail[0]!.slice(0, 40)}`);
    kept += got === "reference_item" ? 0 : row.detail.join("; ").length - (row.detail.join("; ").length - got.length);
    total += row.detail.join("; ").length;
  }
  const ratio = kept / total;
  assert.ok(ratio >= 0.71, `детальность упала ниже прежних 72%: ${(ratio * 100).toFixed(1)}%`);
});

test("golden set: both synthetics are caught — whole item and item in a lead's coat", () => {
  const ref = "Теплота сама идёт от горячего к холодному; КПД цикла Карно меньше единицы; вечный двигатель второго рода невозможен.";
  const items = ref.split("; ").map((s) => s.replace(/\.$/, "").toLowerCase());
  assert.equal(graderReason(items, ref), "reference_item", "целые пункты");
  assert.equal(
    graderReason(items.map((s) => `не названо, что ${s}`), ref),
    "reference_item",
    "приставка оценщика не одевает эхо как своё",
  );
  assert.equal(graderReason(["не указано, что КПД цикла Карно меньше единицы"], ref), "reference_item", "один пункт в пальто");
  assert.ok(
    !isGraderEcho("кратчайшее расстояние до ручки", ref),
    "свои слова с общим термином — не эхо",
  );
});


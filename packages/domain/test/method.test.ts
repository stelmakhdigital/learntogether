import test from "node:test";
import assert from "node:assert/strict";
import {
  calibration,
  CALIBRATION_MIN_CHECKS,
  CAPABILITIES,
  capabilitiesFor,
  checkClaimDependencies,
  checkContradiction,
  checkGoal,
  checkPlanNode,
  checkStepAccept,
  graderReason,
  JUDGE_NOTE_LIMIT,
  LEAK_MIN_TOKENS,
  longestSharedTokenRun,
  limitHit,
  nextPhase,
  optionOrder,
  parseJudgeVerdict,
  PHASES,
  reachedHalfOfPlan,
  TOKEN_RATE,
  tokenRate,
  TURN_LIMITS,
  type Phase,
  type PhaseFacts,
  UNKNOWN_CONFIDENCE,
  verdictForChoice,
  wordsKey,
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
  const say = (missing: string[]) => graderReason(missing, reference).reason;
  // Дословное эхо эталона (с другой регистровой гранью) — вырезается целиком.
  assert.equal(say(["ЭНТРОПИЯ замкнутой системы не убывает"]), "reference_item");
  // Настоящий пропуск ученика — своими словами, в эталон не входит — живёт.
  assert.equal(say(["не сказано, что система должна быть замкнутой"]), "не сказано, что система должна быть замкнутой");
  // Смешанный список: эхо выпадает, настоящий пропуск остаётся один.
  assert.equal(say(["обратимо dS=0, необратимо dS>0", "нет слова «неубывает»"]), "нет слова «неубывает»");
  // Длинная записка оценщика режется по границе, а не идёт на экран целиком.
  const long = say(["пропуск ".repeat(80)]);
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

// Золотой набор Sentry (10 уроков/23 пункта — его dossier; здесь 5 живых рядов
// + батарея рамок). Перепинен echo2: containment (целый пункт в любой рамке,
// шовные пункты <4 слов не режем) + порог почти-дословки (ряд ≥6 слов и ≥
// половины пункта). Рычажная цитата — утечка, ловится; живые замеры Sentry:
// новый порог срезает ровно её и не создаёт новых пустых вердиктов.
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
    // Рычаг: обе строки — почти-дословка (ряды 10 и 9 слов). Утечка, ловится.
    ref: "Момент силы равен произведению модуля силы на плечо — кратчайшее расстояние от оси вращения до линии действия силы.",
    detail: [
      "Момент силы равен произведению модуля силы на плечо",
      "Плечо — это кратчайшее расстояние от оси вращения до линии действия силы",
    ],
    expect: "reference_item",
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

test("golden set: after echo2 six of ten live points arrive, the lever leak is caught", () => {
  let keptChars = 0;
  let totalChars = 0;
  let keptPoints = 0;
  for (const row of GOLDEN) {
    const got = graderReason(row.detail, row.ref);
    assert.equal(got.reason, row.expect, `ряд: ${row.detail[0]!.slice(0, 40)}`);
    keptPoints += row.expect === "reference_item" ? 0 : row.detail.length;
    keptChars += got.reason.length;
    totalChars += row.detail.join("; ").length;
  }
  assert.equal(keptPoints, 6, "выживаемость перепинена: 6 из 10 живых пунктов доезжают (было 7 — рычажная цитата была утечкой)");
  const ratio = keptChars / totalChars;
  assert.ok(ratio >= 0.72 && ratio <= 0.74, `доля знаков ушла от запиненной: ${(ratio * 100).toFixed(1)}%`);
});

test("echo2 battery: any frame around a point is costume — every wrapper is an echo", () => {
  const ref = "Теплота сама идёт от горячего к холодному; КПД цикла Карно меньше единицы; вечный двигатель второго рода невозможен.";
  const point = "теплота сама идёт от горячего к холодному";
  for (const frame of [
    `не отмечено: ${point}`,
    `не прозвучало ${point}`,
    `ученик не назвал: ${point}`,
    `отсутствует: ${point}`,
    `${point} — и это не отметил`,
    `«${point}»`,
  ]) {
    assert.equal(graderReason([frame], ref).reason, "reference_item", `рамка не съедена: ${frame}`);
  }
  // Хвост тоже рамка: пункт + свой хвост.
  assert.equal(graderReason([`${point}, а вот обратный процесс не описан`], ref).reason, "reference_item");
});

test("echo2: short reference points are honest hint material and are not cut", () => {
  const ref = "Энтропия не убывает: для обратимого dS=0, для необратимого dS>0.";
  const got = graderReason(["не сказано, что dS=0 соответствует обратимому процессу"], ref);
  assert.notEqual(got.reason, "reference_item", "короткий пункт (2 слова) целиком в честной подсказке — не эхо");
});

test("echo2: counts come from the same pass — an empty item cannot make N из M lie", () => {
  const ref = "Энтропия замкнутой системы не убывает";
  const got = graderReason(["энтропия замкнутой системы не убывает", "   "], ref);
  assert.equal(got.reason, "reference_item");
  assert.deepEqual({ items: got.items, echoes: got.echoes }, { items: 2, echoes: 2 }, "пустой пункт не доезжает — и не притворяется содержательным");
});

test("echo3: Sentry's battery — diluted frames, oblique case, word edges", () => {
  const refLong = "Нужны три вещи: теплота сама идёт от горячего к холодному; КПД цикла Карно меньше единицы; вечный двигатель второго рода невозможен.";
  const refShort = "Обратимо dS=0, необратимо dS>0; система идёт в более вероятные макросостояния.";
  const refLever = "Момент силы равен произведению модуля силы на плечо — кратчайшее расстояние от оси вращения до линии действия силы.";
  const cut = (item: string, ref: string) => graderReason([item], ref).reason === "reference_item";
  // Рамка, разбавившая цитату до 33% — целый пункт внутри, containment после
  // дробности «: , .» его видит.
  assert.ok(cut("ученик не объяснил теплота сама идёт от горячего к холодному", refLong), "рамка 11 слов");
  assert.ok(
    cut(
      "ученик не объяснил, почему теплота сама идёт от горячего к холодному, и что из этого следует для любой реальной тепловой машины",
      refLong,
    ),
    "разбавленная рамка 20 слов",
  );
  // Косой падеж с длинной рамкой: ряд 9 слов ≥ абсолютного порога — эхо (44%).
  assert.ok(
    cut(
      "здесь не показано, что речь про кратчайшее расстояние от оси вращения до линии действия силы, а не про длину самого рычага в метрах",
      refLever,
    ),
    "косой падеж, длинная рамка",
  );
  // Косой падеж с короткой рамкой: ряд 7 из 12 — половина пункта цитатой,
  // резётся порогом доли (как резал уже echo2).
  assert.ok(
    cut("не названо отсутствие кратчайшего расстояния от оси вращения до линии действия силы", refLever),
    "косой падеж, короткая рамка",
  );
  // Короткий пункт в честной подсказке — не резать.
  assert.ok(!cut("не сказано, что обратимо dS=0", refShort), "dS=0");
  // Пункт из шести слов целиком — резать.
  assert.ok(cut("не названо, что система идёт в более вероятные макросостояния", refShort), "шесть слов целиком");
  // Своими словами и честный термин — живы.
  assert.ok(!cut("не сказано, что часть теплоты обязана уйти в холодный нагреватель", refLong), "своими словами");
  assert.ok(!cut("нет опоры на более вероятные макросостояния как объяснение", refShort), "термин три слова");
  // Границы слов: «на» не находится внутри «накладная».
  assert.ok(
    !cut("нет опоры на накладную как подтверждение", "Нужны на накладной подписи двух сторон"),
    "граница слова: «на» не сидит внутри «накладную»",
  );
});

test("item 15: the chars/token course starts low and is clamped to 2..4", () => {
  assert.equal(TOKEN_RATE.start, 2, "старт — пессимистичный пол");
  assert.equal(tokenRate(6000, 2000), 3, "живой курс считается из usage");
  assert.equal(tokenRate(60000, 2000), 4, "скачок зажат сверху — странный вызов не разгоняет бюджет");
  assert.equal(tokenRate(1000, 2000), 2, "тихий вызов не роняет бюджет ниже пола");
  assert.equal(tokenRate(100, 0), 2, "эндпоинт без usage не двигает курс");
});

test("the leak rule measures word runs, not character stretches", () => {
  // wordsKey ровняет регистр, ё, пунктуацию и пробелы — сравнение идёт по этим строкам.
  const claim = wordsKey("энтропия — логарифм числа микросостояний в замкнутой системе");
  // Дословная цитата узла (4+ токена подряд) — утечка, и меряется она целиком.
  const verbatim = wordsKey("Что происходит: энтропия замкнутой системы не убывает?!");
  assert.equal(longestSharedTokenRun(verbatim, wordsKey("энтропия замкнутой системы не убывает")), 5);
  // Тема, а не цитата: общая трёхсловная падежная фраза («в замкнутой системе»,
  // 21 знак) — это ровно тот случай, ради которого узел и называют в check_ask.
  assert.equal(longestSharedTokenRun(wordsKey("Что происходит с энтропией в замкнутой системе?"), claim), 3);
  assert.equal(longestSharedTokenRun(wordsKey("Как считается работа адиабатного расширения за цикл?"), wordsKey("работа адиабатного расширения идеального газа")), 3);
  // Порог назван числом и он отделяет цитату от темы, а не длину строки от длины строки.
  assert.equal(LEAK_MIN_TOKENS, 4, "четыре токена подряд — цитата; три — ещё тема");
  assert.equal(longestSharedTokenRun("", claim), 0, "пустая строка ничего не делит");
  // Регистр, Ё и пунктуация не обходят сверку: сравниваются приведённые строки,
  // поэтому та же цитата в крике и с Ё считается столь же дословной.
  assert.equal(longestSharedTokenRun(wordsKey("ЭНТРОПИЯ ЗАМКНУТОЙ СИСТЕМЫ НЕ УБЫВАЕТ!"), wordsKey("энтропия замкнутой системы не убывает")), 5);

});


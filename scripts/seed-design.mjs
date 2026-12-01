// Seed the design-review database: real shapes of data the UI must survive —
// long Russian titles, short ones, waiting checks, full transcripts, a graph
// with several kinds of nodes, cards due in the past, calibration history.
// Usage: node scripts/seed-design.mjs <db-file>
import {
  appendEvent,
  createCard,
  createCheck,
  ensureLesson,
  freshSession,
  gradeCheck,
  gradeFreeCheck,
  migrate,
  openDb,
  savePositions,
  setAim,
  setPhase,
  setModel,
} from "../packages/data/src/index.ts";
import { computeLayout } from "../packages/domain/src/layout.ts";
import { fileURLToPath } from "node:url";
const MIGRATIONS = fileURLToPath(new URL("../packages/data/migrations", import.meta.url));

const dbFile = process.argv[2];
if (!dbFile) throw new Error("нужен путь к базе");
const db = openDb(dbFile);
migrate(db, MIGRATIONS, dbFile);

const at = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
const long =
  "Как отличать причинное объяснение от правдоподобной истории: проверять контрфактическим вопросом и искать предсказание";
const titles = [
  "Энтропия и свободный ответ",
  long,
  "Смешанные дроби",
  "Договорная ответственность поставщика перед мелким покупателем по практике арбитражных споров 2024–2026",
  "Rust: владение и заимствование",
  "p-NPComplete",
  "Как слушать лекцию и не переписывать доску",
  "Когортный анализ без паники",
  "Фуга: тема, ответ, противосложение",
  "Тысяча и одно исключение из правил переноса",
  "SQL: окно, ранжирование, рамки",
  "Sleep hygiene для сменных графиков",
];
const phases = ["probing", "planned", "teaching", "held", "start"];

const sessions = titles.map((title) => freshSession(db, title.slice(0, 200)));
sessions.forEach((s, i) => {
  ensureLesson(db, s.id);
  // phase transitions must be legal; keep it simple: only reachable ones
  const phase = phases[i % phases.length];
  try {
    if (phase !== "start") setPhase(db, s.id, "probing");
    if (["planned", "teaching", "held"].includes(phase)) setPhase(db, s.id, "planned");
    if (["teaching", "held"].includes(phase)) setPhase(db, s.id, "teaching");
    if (phase === "held") setPhase(db, s.id, "held");
  } catch {
    /* keep start */
  }
  if (i % 3 !== 2) setAim(db, s.id, "Разобраться и уметь объяснить своими словами", "Объясню без подглядывания и приведу пример");
});

// Waiting checks: some sessions have an open check the learner has not answered.
const waitingSessions = [sessions[0], sessions[3], sessions[6], sessions[9]];
for (const s of waitingSessions) {
  createCheck(db, {
    sessionId: s.id,
    prompt: "Одним предложением: что меняется, если убрать главный фактор?",
    reference: "Ответ показывает причинную связь, а не пересказ",
    options: ["Ничего не изменится", "Исчезнет следствие", "Станет только медленнее", "Зависит от контекста, нужен пример"],
    correctIndex: 1,
  });
}

// One rich transcript for the lesson screen.
const rich = sessions[0];
appendEvent(db, { sessionId: rich.id, type: "aim", actor: "teacher", payload: { aim: setAim(db, rich.id, "Строить свободный ответ: тезис, две опоры, вывод", "Через 1-2 минуты подготовки дам связный ответ на свежий вопрос").aim, ready_when: "Через 1-2 минуты подготовки дам связный ответ на свежий вопрос" } });
appendEvent(db, { sessionId: rich.id, type: "say", actor: "teacher", payload: { text: "Привет! Сегодня собираем свободный ответ: тезис, две разные опоры, вывод. Начнём с того, что тебе уже знакомо." } });
appendEvent(db, { sessionId: rich.id, type: "say", actor: "learner", payload: { text: "Я умею пересказывать текст, но когда вопрос новый — впадаю в ступор и начинаю цитировать." } });
appendEvent(db, { sessionId: rich.id, type: "say", actor: "teacher", payload: { text: "Ступор на новом вопросе — это не незнание, а отсутствие опоры для сборки ответа. Соберём её. Формула ответа короткая: $T \\rightarrow O_1 + O_2 \\rightarrow B$, где тезис спорный, опоры разных родов, вывод возвращает к тезису." } });
const c1 = createCheck(db, {
  sessionId: rich.id,
  prompt: "Что такое энтропия в замкнутой системе?",
  reference: "Мера числа микросостояний; в замкнутой системе не убывает",
  options: ["Мера числа микросостояний", "Сколько тепла в теле", "Мера беспорядка в бытовом смысле", "Энергия частиц"],
  correctIndex: 0,
});
gradeCheck(db, c1.id, 0);
appendEvent(db, { sessionId: rich.id, type: "verdict", actor: "server", payload: { check_id: c1.id, verdict: "correct", why: "точно названа мера", confidence: 3, reference: "Мера числа микросостояний; в замкнутой системе не убывает" } });
appendEvent(db, { sessionId: rich.id, type: "node", actor: "server", payload: { node_id: "nd_seed_entropy", title: "Энтропия — мера числа микросостояний", from: "verdict" } });
const c2 = createCheck(db, {
  sessionId: rich.id,
  prompt: "Почему второй закон угрожает «вечному движению»?",
  kind: "free",
  points: ["энтропия замкнутой системы не убывает", "часть энергии всегда рассеивается в тепло"],
  reference: "Без притока энергии порядок сам не восстанавливается: сумма энтропий не убывает, часть энергии уходит в микросостояния, недоступные для работы.",
});
gradeFreeCheck(db, c2.id, "incorrect");
appendEvent(db, { sessionId: rich.id, type: "say", actor: "learner", payload: { text: "потому что энергия теряется и мотор встанет" } });
appendEvent(db, { sessionId: rich.id, type: "verdict", actor: "server", payload: { check_id: c2.id, verdict: "incorrect", why: "нет про неубывание энтропии — энергия не «теряется», а переходит в недоступную форму", confidence: 5, reference: "Энергия не теряется: переходит в микросостояния, недоступные для работы" } });
appendEvent(db, { sessionId: rich.id, type: "say", actor: "teacher", payload: { text: "Смотри на разницу: «энергия теряется» и «энергия переходит в форму, недоступную для работы». Второе и есть второй закон: $$\\Delta S_{\\text{всел}} = \\Delta S_{\\text{сист}} + \\Delta S_{\\text{сред}} \\ge 0$$" } });
appendEvent(db, { sessionId: rich.id, type: "sidechat", actor: "server", payload: { quote: "энергия переходит в форму, недоступную для работы", question: "это и есть «тепловая смерть»?", answer: "Да, в масштабе Вселенной: если энтропия растёт всегда, градиенты, на которых работает любая машина, однажды сгладятся. Масштаб времени — непостижимо большой, и локальные oasis порядка закону не противоречат." } });
appendEvent(db, { sessionId: rich.id, type: "tool_denied", actor: "server", payload: { tool: "check_ask", why: "фаза не даёт право на проверку" } });
appendEvent(db, { sessionId: rich.id, type: "turn_stopped", actor: "server", payload: { round: 2 } });
appendEvent(db, { sessionId: rich.id, type: "limit_hit", actor: "server", payload: { round: 12, budget: "tool-calls" } });
appendEvent(db, { sessionId: rich.id, type: "phase", actor: "server", payload: { phase: "teaching" } });
appendEvent(db, { sessionId: rich.id, type: "card", actor: "server", payload: { card_id: "cd_seed_1", node_id: "nd_seed_entropy", cue: "Одним предложением: что энтропия считает?", points: ["число микросостояний"] } });
setModel(db, rich.id, "Qwen3.8-Flash-Next-NVFP4", "off");

// Graph: nodes of every kind, links of every kind, positions from the same
// deterministic layout the server uses.
const nodeSpecs = [
  ["Энтропия — мера числа микросостояний", "concept", 3, -2],
  ["Второй закон: сумма энтропий не убывает", "concept", 2, -1],
  ["Свободный ответ: тезис → опоры → вывод", "concept", 4, 1],
  ["Причина против правдоподобной истории", "concept", 1, 0],
  ["Контрфактический вопрос", "question", 2, 2],
  ["Конспект лекции 2026-11-18", "source", 0, 0],
  ["Строить свободный ответ на свежий вопрос", "aim", 5, -3],
  ["Микросостояния недоступны для работы", "concept", 2, 3],
  ["Энергия «теряется»", "question", 1, -4],
  ["Порядок сам не восстанавливается", "concept", 3, 4],
  ["Градиенты сгладятся — тепловая смерть", "concept", 0, 5],
  ["Оазисы порядка не противоречат закону", "question", 1, 3],
  ["Договорная ответственность: неустойка и убытки", "concept", 2, 0],
  ["Реестр арбитражной практики 2026", "source", 0, 1],
  ["Мелкий покупатель — слабая сторона договора", "question", 1, -1],
  ["Владение закрывается в конце области видимости", "concept", 4, -2],
  ["Заимствование не переносит владение", "concept", 3, -3],
  ["Rust reference не может пережить владельца", "concept", 2, -5],
  ["Фуга: тема в тонике, ответ в домминанте", "concept", 2, 5],
  ["Подготовка — противосложение и стретто", "concept", 1, 6],
  ["Оконные функции считают строки в рамке", "concept", 3, 4],
  ["RAM-модель памяти: стек и куча", "concept", 1, 7],
  ["Вечное движение невозможно", "concept", 2, -6],
  ["Сон по сменам: свет и якорь сна", "concept", 1, 8],
];
const ids = nodeSpecs.map((spec, i) => `nd_seed_${String(i + 1).padStart(2, "0")}`);
nodeSpecs.forEach(([title, kind, rating], i) => {
  db.prepare(
    "insert into node (id, kind, title, summary, rating, due_at, source_session, created_at) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing",
  ).run(
    ids[i],
    kind,
    title,
    i % 3 === 0 ? "Узел собран из принятой проверки; опоры и возражения видны на экране узла." : "",
    rating,
    i % 4 === 0 ? at(1) : at(-3 - i),
    i % 4 === 0 ? sessions[0].id : sessions[(i % sessions.length) + 1]?.id ?? null,
    at(i),
  );
});
const link = (a, b, kind) =>
  db.prepare("insert into edge (id, from_node, to_node, kind, weight, created_at) values (?, ?, ?, ?, 1, ?) on conflict (from_node, to_node, kind) do nothing")
    .run(`ed_seed_${a}_${b}_${kind}`, ids[a], ids[b], kind, at(1));
link(0, 6, "supports");
link(1, 0, "supports");
link(7, 1, "supports");
link(8, 1, "contradicts");
link(9, 1, "supports");
link(10, 9, "supports");
link(11, 10, "contradicts");
link(2, 6, "supports");
link(3, 2, "supports");
link(4, 3, "contradicts");
link(5, 0, "relates");
link(12, 13, "supports");
link(14, 12, "contradicts");
link(15, 16, "supports");
link(16, 17, "supports");
link(18, 19, "supports");
link(20, 2, "relates");
link(21, 15, "contradicts");
link(22, 8, "contradicts");
link(23, 20, "supports");

// Positions: the same deterministic layout the server would compute once.
const layoutNodes = nodeSpecs.map((spec, i) => ({ id: ids[i], x: 0, y: 0 }));
const edges = db.prepare("select from_node as a, to_node as b from edge where id like 'ed_seed_%'").all();
const layout = computeLayout(
  layoutNodes,
  edges.map((e) => ({ from: e.a, to: e.b })),
);
savePositions(db, layout);

// Cards: two due in the past, one fresh.
createCard(db, { nodeId: ids[0], cue: "Одним предложением: что энтропия считает?", points: ["число микросостояний", "связь с вероятностью макросостояния"] });
createCard(db, { nodeId: ids[15], cue: "Когда закрытие владения ломает код? Приведи пример.", points: ["конец области видимости", "use after close на практике"] });
createCard(db, { nodeId: ids[2], cue: "Собери скелет свободного ответа на любой вопрос.", points: ["спорный тезис", "опоры разных родов", "вывод возвращает к тезису"] });
db.prepare("insert into card (id, node_id, cue, points, deck_id, created_at) values ('cd_seed_4', ?, ?, ?, 'deck_default', ?) on conflict (id) do nothing").run(
  ids[12],
  "Чем неустойка отличается от убытков в споре с поставщиком?",
  JSON.stringify(["неустойка по договору", "убытки сверх неустойки", "бремя доказывания"]),
  at(1),
);

// Reviews ledger with confidence history for calibration rows.
const reviews = freshSession(db, "повторения");
for (const [node, conf, correct] of [
  [ids[0], 4, true, 6],
  [ids[0], 5, false, 4],
  [ids[15], 2, true, 3],
  [ids[2], 3, true, 2],
  [ids[12], 5, true, 1],
  [ids[12], 4, false, 0.5],
]) {
  appendEvent(db, { sessionId: reviews.id, type: "say", actor: "learner", payload: { text: correct ? "ответ, покрывший пункты" : "ответ мимо одного пункта" } });
  appendEvent(db, {
    sessionId: reviews.id,
    type: "verdict",
    actor: "server",
    payload: { card_id: "cd_seed_1", node_id: node, verdict: correct ? "correct" : "incorrect", why: correct ? "покрыто" : "нет одного пункта", confidence: conf },
  });
}
// Two nodes live in review with the due date arrived (FSRS state included,
// otherwise the deck table honestly says "0 due").
db.prepare("update node set due_at = ?, fsrs_state = 'review', stability = 6, stability_fast = 5, difficulty = 4, reps = 5, last_at = ? where id in (?, ?)").run(at(0.1), at(3), ids[0], ids[2]);

console.log(`seeded ${dbFile}: ${titles.length} сессий, ${nodeSpecs.length} узлов, карточки, журнал повторений`);

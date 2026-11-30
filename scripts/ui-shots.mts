// Screenshots of the lesson screen for the stage acceptance (docs/ui.md):
// empty list -> lesson with a short feed -> card states in both themes with a
// keyboard run and axe -> a feed of 500+ records -> the server dies under the
// retry: the refusal appears at the answer button, the feed stays (stale).
//
//   pnpm build:ui && node scripts/ui-shots.mts   # writes /tmp/lth-shots
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { optionOrder } from "../packages/domain/src/index.ts";
import { acceptStep, addPlanNode, appendEvent, createSession, layoutGraph, migrate, openCheck, openContradiction, openDb, openStep, recordAnswer, recordClaim } from "../packages/data/src/index.ts";
import { buildApp } from "../packages/server/src/app.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.LTH_SHOTS_DIR ?? "/tmp/lth-shots";
mkdirSync(out, { recursive: true });

const dbFile = join(mkdtempSync(join("/tmp", "lth-shot-")), "shot.db");
const db = openDb(dbFile);
migrate(db, { dir: join(root, "packages/data/migrations"), file: dbFile });

const app = buildApp({ db, token: "shot-token", uiDist: join(root, "apps/ui/dist"), transport: () => turtleModel });
await app.listen({ host: "127.0.0.1", port: 0 });
const info = app.server.address();
if (info === null || typeof info === "string") throw new Error("сервер не слушает порт");
const address = `http://127.0.0.1:${info.port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

// The teacher for shots: speaks slowly so growth is visible across two frames,
// one turn is meant to be stopped, one breaks mid-word — the refusal the
// learner must meet at the button. The last turn is the retry that gets through.
const scripts: { words: string[]; every: number; breakAfter?: number }[] = [
  { words: ["Держи", " мысль", " и передаю", " её частями;", " живой текст", " важнее тишины."], every: 220 },
  { words: ["Длинный", " ход", " учитель", " сегодня", " не", " дочитает."], every: 300 },
  { words: ["Половина", " ответа,"], every: 200, breakAfter: 1 },
  { words: ["Ход", " сложился."], every: 150 },
];
let turtleTurn = 0;
const nap = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("запрос остановлен по команде"));
      },
      { once: true },
    );
  });
const turtleModel = {
  label: "модель-черепаха",
  async chatStream(request: { signal?: AbortSignal }, onDelta: (text: string) => void) {
    const step = scripts[Math.min(turtleTurn, scripts.length - 1)]!;
    turtleTurn += 1;
    let text = "";
    for (let index = 0; index < step.words.length; index += 1) {
      if (step.breakAfter === index) throw new Error("модель кончилась на полуслове");
      await nap(step.every, request.signal);
      text += step.words[index];
      onDelta(step.words[index]!);
    }
    return { text, toolCalls: [], usage: { input: 120, output: 24, cacheRead: 0 }, stop: "stop", model: "модель-черепаха" };
  },
  async chat(request: { signal?: AbortSignal }) {
    return await turtleModel.chatStream(request, () => undefined);
  },
};
const shot = async (name: string) => {
  await page.screenshot({ path: join(out, name), full_page: true });
  console.log(`снимок: ${join(out, name)}`);
};

/**
 * Единственный помощник тематных кадров. Кадр, чьё имя обещает тему
 * (-dark/-light), снимается свежей страницей с явным colorScheme и сверяет
 * matchMedia с подписью имени: расхождение — падение скрипта, а не «доверимся
 * emulateMedia в трёх местах». Темы без суффикса в имени не обещаются.
 * at(p) — произвольный путь к кадру (форма B2); без него — декларативные
 * openLesson/toMap/openSpeech (форма B1/B3).
 */
const snapTheme = async (
  name: string,
  opts: { wait?: string; width?: number; height?: number; selector?: string; hasText?: string; toMap?: boolean; openLesson?: string; openSpeech?: boolean; at?: (p: Page) => Promise<void>; fullPage?: boolean },
): Promise<void> => {
  const scheme = name.includes("-light") ? "light" : "dark";
  const fresh = await browser.newPage({
    viewport: { width: opts.width ?? 1280, height: opts.height ?? 900 },
    colorScheme: scheme,
  });
  try {
    await fresh.goto(address, { waitUntil: "load" });
    if (opts.at !== undefined) {
      await opts.at(fresh);
    } else {
      if (opts.openLesson !== undefined) await fresh.getByRole("button", { name: opts.openLesson, exact: true }).click();
      if (opts.toMap === true) await fresh.getByRole("button", { name: "Граф", exact: true }).click();
      if (opts.wait !== undefined) await fresh.locator(opts.wait).first().waitFor({ state: "attached", timeout: 20_000 });
      if (opts.openSpeech === true) {
        // Длинная реплика свёрнута по блокам — кадр прозы снимается раскрытой.
        const folds = fresh.locator("details.speech summary");
        for (let i = 0; i < (await folds.count()); i += 1) await folds.nth(i).click();
      }
    }
    const matches = await fresh.evaluate((s) => matchMedia(`(prefers-color-scheme: ${s})`).matches, scheme);
    if (!matches) throw new Error(`кадр ${name}: страница не в теме ${scheme}`);
    const target =
      opts.selector === undefined
        ? fresh
        : opts.hasText !== undefined
          ? fresh.locator(opts.selector, { hasText: opts.hasText }).first()
          : fresh.locator(opts.selector).first();
    await target.screenshot({
      path: join(out, name),
      ...(opts.selector === undefined ? { fullPage: opts.fullPage ?? true } : {}),
    });
    console.log(`снимок: ${join(out, name)}`);
  } finally {
    await fresh.close();
  }
};

await page.goto(address);
await page.getByText("Уроков пока нет").waitFor();
await shot("01-list-empty.png");

// Seed after the first shot: the same server now has lessons to show.
const short = createSession(db, { title: "Ряды" });
appendEvent(db, { sessionId: short.id, type: "teacher_text", actor: "teacher", payload: { text: "Прежде чем говорить о рядах, проверю, что ты уже держишь. Что, по-твоему, происходит с частичками в замкнутой коробке — порядок растёт или убывает?" } });
appendEvent(db, { sessionId: short.id, type: "say", actor: "learner", payload: { text: "кажется, беспорядка становится больше" } });
const node1 = addPlanNode(db, { sessionId: short.id, title: "Энтропия", why: "мера беспорядка", readyWhen: "ученик объясняет сам" });
const step1 = openStep(db, { sessionId: short.id, planNodeId: node1.id });
const first = openCheck(db, {
  sessionId: short.id,
  stepId: step1.id,
  kind: "choice",
  stem: "Что не убывает в замкнутой системе?",
  options: ["энтропия", "порядок", "скорость"],
  correct: 0,
});
recordAnswer(db, { checkId: first.check.id, chosen: 0, confidence: 70 });
appendEvent(db, { sessionId: short.id, type: "teacher_text", actor: "teacher", payload: { text: "Верно. Теперь своими словами: почему энтропия — это про число способов, а не про беспорядок в бытовом смысле?" } });
const node2 = addPlanNode(db, { sessionId: short.id, title: "Число микросостояний", why: "опора для энтропии", readyWhen: "свободный ответ" });
const step2 = openStep(db, { sessionId: short.id, planNodeId: node2.id });

// One open check per session is the storage rule. For the shot demo the rows
// are closed by hand; the feed decides the card state, and it has no verdict
// events for these checks — so the cards show open, exactly as a learner sees.
const closeRow = (id: string) =>
  db.prepare('update "check" set closed_at = ?, answered_at = ? where id = ?').run(new Date().toISOString(), new Date().toISOString(), id);

const freeTalk = openCheck(db, { sessionId: short.id, stepId: step2.id, kind: "explain", stem: "Своими словами: почему энтропия — это число микросостояний?", reference: "ЭТАЛОН-НЕ-НАРУЖУ: логарифм числа микросостояний" });
closeRow(freeTalk.check.id);

// The card states the acceptance asks to see: an open choice, a wrong answer,
// and an explain whose grader never answered (the answer stands, the check stays open).
const wrongChoice = openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "choice",
  stem: "Что не убывает в замкнутой системе — второй заход?",
  options: ["энтропия", "порядок", "скорость"],
  correct: 0,
});
// Pick a shown option that is not the correct one under this check's shuffle.
const wrongOrder = optionOrder(wrongChoice.check.id, wrongChoice.view.options.length);
const shownWrong = wrongOrder.findIndex((stored) => stored !== wrongChoice.check.correct_choice);
recordAnswer(db, { checkId: wrongChoice.check.id, chosen: shownWrong, confidence: 50 });
const judgeCheck = openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "explain",
  stem: "Почему рост энтропии не запрещает порядку возникать локально?",
  reference: "ЭТАЛОН-НЕ-НАРУЖУ: локальные убыли компенсируются",
});
recordAnswer(db, { checkId: judgeCheck.check.id, text: "локально может, суммарно нет", confidence: 50 });
closeRow(judgeCheck.check.id);

const OPEN_STEM = "Что обозначает температура в этом разговоре?";
openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "choice",
  stem: OPEN_STEM,
  options: ["среднюю кинетическую энергию", "полную энергию тела", "давление газа", "объём коробки"],
  correct: 0,
});


// Урок для клавиатурного обхода карточки в четырёх состояниях: ответ уходит
// именно сюда, чтобы «Ряды» остался с открытой карточкой для кадров 06/08.
const swept = createSession(db, { title: "Обходы" });
appendEvent(db, { sessionId: swept.id, type: "teacher_text", actor: "teacher", payload: { text: "Здесь мы просто проходим карточку клавиатурой до конца." } });
const sweepNode = addPlanNode(db, { sessionId: swept.id, title: "Обход", why: "клавиатурный контракт", readyWhen: "список остановов" });
const sweepStep = openStep(db, { sessionId: swept.id, planNodeId: sweepNode.id });
const SWEEP_STEM = "Что держит узел знания от сомнения?";
openCheck(db, {
  sessionId: swept.id,
  stepId: sweepStep.id,
  kind: "choice",
  stem: SWEEP_STEM,
  options: ["опоры, которые за него держат", "красивая формулировка", "количество упоминаний"],
  correct: 0,
});

const long = createSession(db, { title: "Долгий разговор" });
for (let i = 1; i <= 520; i += 1) {
  appendEvent(db, i % 2 === 0
    ? { sessionId: long.id, type: "teacher_text", actor: "teacher", payload: { text: `Ход учителя номер ${i}: держи мысль про ${i} и попробуй связать её с предыдущей.` } }
    : { sessionId: long.id, type: "say", actor: "learner", payload: { text: `моя реплика ${i}` } });
}

const HELD = [
  "энтропия — логарифм числа микросостояний",
  "в замкнутой системе энтропия не убывает",
  "обратимо — dS=0, необратимо — dS>0",
  "температура — средняя кинетическая энергия",
  "порядок локален, суммарно платим энтропией",
  "теплота сама не течёт от холодного к горячему",
  "число способов растёт быстрее числа частиц",
  "логарифм превращает перемножение состояний в сложение",
  "макросостояние — это сколько микросостояний его дают",
  "равновероятны микросостояния, а не макросостояния",
  "максимум энтропии — равновесие",
  "тепловая смерть — предел, а не событие календаря",
  "информация Шеннона совпадает по форме с энтропией",
  "для малых систем флуктуации не запрещены, а редки",
];
// Проза и рейл (design/wave2-rail): живой markdown учителя, план из 12 узлов,
// 14 удержанных — всё через те же репозитории, что читает экран (state.rail).
const prose = createSession(db, { title: "Энтропия: лекция" });
appendEvent(db, { sessionId: prose.id, type: "teacher_text", actor: "teacher", payload: { text: [
  "## Второе начало одним взглядом",
  "",
  "Ты держишь **две** вещи: число способов и стрелу времени. Соберём их вместе.",
  "",
  "- энтропия — это $S = k \\ln W$, логарифм числа микросостояний;",
  "- рост энтропии — не запрет порядка, а **перевес** вероятностей;",
  "- локальный порядок оплачивается ростом где-то ещё.",
  "",
  "| величина | смысл | единица СИ | как держится | откуда пришла | куда пойдёт |",
  "|---|---|---|---|---|---|",
  "| S | энтропия, логарифм числа микросостояний | Дж/К | держу твёрдо | статфизика, счётчик состояний | учебник и задача |",
  "| T | температура, средняя кинетическая энергия | К | держу твёрдо | кинетическая теория газа | лабораторная работа |",
  "| W | число микросостояний макросостояния | безразмерно | держу твёрдо | комбинаторика | карточка проверки |",
  "| Q | теплота как способ передачи энергии | Дж | держу с подсказки | теплообмен, остывающий чай | расчёт смеси |",
  "| ΔS | изменение энтропии процесса | Дж/К | держу твёрдо | второе начало, доска | необратимые процессы |",
  "| k | постоянная Больцмана, масштаб К в Дж | Дж/К | пока не держу | справочная таблица | пересчёт энергии |",
  "",
  "Скорость изменения энтропии пишем как $\\frac{dS}{dt} \\geq 0$; если формально,",
  "$$\\int_0^{\\infty} \\frac{dS}{dt}\\,dt \\geq 0$$",
  "",
  "> Запомни одну строку: энтропия — про число способов, а не про беспорядок в бытовом смысле.",
  "",
  "Плохо набранная формула выглядит так: $\\warpcore{S}$ — я её отдаю как есть.",
  "",
  "`entropy(state) = k * log(W(state))`",
].join("\n") } });
const proseNodes: string[] = [];
for (const [title, why] of [
  ["число способов", "без счётчика состояний всё остальное — слова"],
  ["равновероятность", "на чём стоит подсчёт"],
  ["энтропия как логарифм", "чтобы складывать, а не перемножать"],
  ["стрела времени", "зачем вообще второе начало"],
  ["неубывание в замкнутой", "формулировка, которую держишь сам"],
  ["обратимый предел", "где стрела стоит"],
  ["необратимость", "почему чай остывает"],
  ["локальные убыли", "порядок возможен, кто платит"],
  ["тепловая смерть", "далёкий предел стрелы"],
  ["энтропия и информация", "где формула встречается снова"],
  ["границы применимости", "где закон молчит"],
  ["мост к термодинамике", "связка с привычными величинами"],
] as const) {
  proseNodes.push(addPlanNode(db, { sessionId: prose.id, title, why, readyWhen: "назовёт своими словами" }).id);
}
// Шаг открыт на третьем узле — он «сейчас». Каждое удержанное рождается из
// принятого шага — правило графа, поэтому держим 14 принятых шагов.
openStep(db, { sessionId: prose.id, planNodeId: proseNodes[2]! });
db.prepare("update plan_node set accepted_at = ? where session_id = ? and position <= 2").run(new Date().toISOString(), prose.id);
let rootClaimId = "";
const holderNodes = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11];
for (let n = 0; n < 14; n += 1) {
  const holder = openStep(db, { sessionId: prose.id, planNodeId: proseNodes[holderNodes[n % holderNodes.length]!]! });
  const passed = openCheck(db, { sessionId: prose.id, stepId: holder.id, kind: "explain", stem: `Повтори узел ${n + 1} одним словом`, reference: `ЭТАЛОН-НЕ-НАРУЖУ ${n}` });
  closeRow(passed.check.id);
  db.prepare("insert into verdict (id, check_id, status, reason, detail, created_at) values (?, ?, 'passed', 'reference_covered', null, ?)").run(`vrd_shot_${passed.check.id.slice(4)}`, passed.check.id, new Date().toISOString());
  acceptStep(db, { sessionId: prose.id, stepId: holder.id });
  const claim = recordClaim(db, {
    sessionId: prose.id,
    originStepId: holder.id,
    text: HELD[n]!,
    ...(n === 0 ? { isRoot: true } : { dependsOn: [rootClaimId] }),
  });
  if (n === 0) rootClaimId = claim.id;
}

await page.reload();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByRole("listitem").first().waitFor();
const leaked = await page.content();
if (leaked.includes("ЭТАЛОН-НЕ-НАРУЖУ")) throw new Error("эталон протёк в интерфейс");
if (leaked.includes("correct_choice")) throw new Error("ключ протёк в интерфейс");
await shot("02-lesson-short.png");

// ---- Card acceptance: states in both themes, keyboard contract, axe. ----
const ok = (label: string) => console.log(`[ok] ${label}`);
const cardGroup = page.getByRole("radiogroup", { name: OPEN_STEM });
await cardGroup.waitFor();
const radios = cardGroup.locator('[role="radio"]');
const selectedIndexOf = async () => radios.evaluateAll((nodes) => nodes.findIndex((n) => n.getAttribute("aria-checked") === "true"));
const focusedIndexOf = async () =>
  radios.evaluateAll((nodes) => {
    const active = document.activeElement;
    return nodes.findIndex((n) => n === active || n.contains(active));
  });
const focusInsideGroup = () =>
  page.evaluate((stem) => {
    const group = document.querySelector(`[role="radiogroup"][aria-label="${stem}"]`);
    return group !== null && (document.activeElement === group || group.contains(document.activeElement));
  }, OPEN_STEM);

await radios.first().evaluate((node) => node.focus());
await page.keyboard.press("ArrowDown");
if ((await focusedIndexOf()) !== 1) throw new Error("стрелка не переставила фокус");
if ((await selectedIndexOf()) !== -1) throw new Error("стрелка выбрала вариант");
ok("стрелки только двигают фокус");
await page.keyboard.press("Enter");
if ((await selectedIndexOf()) !== 1) throw new Error("Enter не выбрал вариант");
ok("Enter выбирает вариант под фокусом");
await page.keyboard.press("ArrowUp");
if ((await selectedIndexOf()) !== 1) throw new Error("стрелка вверх сбросила выбор");
ok(" стрелка вверх не снимает выбор");
await page.keyboard.press("Escape");
if ((await selectedIndexOf()) !== -1) throw new Error("Escape не снял выбор");
if (!(await focusInsideGroup())) throw new Error("Escape увёл фокус из группы");
ok("Escape снимает выбор, фокус остаётся в группе");
await page.keyboard.press("ArrowDown");
const back = await focusedIndexOf();
if (back < 0) throw new Error("из группы не вернуться к варианту");
await page.keyboard.press("Enter");
if ((await selectedIndexOf()) !== back) throw new Error("Enter после возврата не выбрал");
ok(`возврат в группу: выбран вариант ${back + 1}`);

const confidence = page.getByRole("radiogroup", { name: "уверенность" }).first();
const stopped = await confidence.locator('[role="radio"]').allTextContents();
if (stopped.join(",") !== "0,30,50,70,90,100") throw new Error(`ступени уверенности съехали: ${stopped}`);
ok("уверенность — ступени 0/30/50/70/90/100, не слайдер");

// Segment scale (design wave 2): the six stops stay on one line and keep a
// 44px press target even at 375px — the narrow case Frame flagged as the risk.
await page.setViewportSize({ width: 375, height: 812 });
const boxes = await confidence.locator('[role="radio"]').evaluateAll((nodes) =>
  nodes.map((n) => {
    const r = n.getBoundingClientRect();
    return { top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  }),
);
if (!boxes.every((b) => b.top === boxes[0]!.top)) throw new Error("шкала уверенности перенеслась в несколько рядов на 375px");
if (!boxes.every((b) => b.width >= 44 && b.height >= 44)) throw new Error(`сегмент меньше 44px: ${JSON.stringify(boxes)}`);
// Хит-тест: центр каждой из шести стопов дозируем пальцем на 375 — если шкала
// листается, до стопы доезжаем скроллом, и под центром лежит именно она.
for (let stop = 0; stop < boxes.length; stop += 1) {
  const one = confidence.locator('[role="radio"]').nth(stop);
  // elementFromPoint меряет в координатах вьюпорта: шкала обязана быть в нём.
  await one.scrollIntoViewIfNeeded();
  await one.evaluate(async (node) => {
    const n = node as HTMLElement;
    const group = n.closest(".radio-group") as HTMLElement;
    const target = n.offsetLeft - group.clientWidth / 2 + n.offsetWidth / 2;
    const before = group.scrollLeft;
    group.scrollLeft = target;
    // Ждём scrollend, а не таймаут: если позиция не сдвинулась — события не
    // будет, и это тоже «прокрутка завершилась».
    if (group.scrollLeft !== before) {
      await new Promise<void>((resolve) => {
        group.addEventListener("scrollend", () => resolve(), { once: true });
      });
    }
    // пара кадров после прокрутки: геометрия должна совпасть с хит-тестом
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const groupBox = await confidence.boundingBox();
  const oneBox = await one.boundingBox();
  if (groupBox === null || oneBox === null) throw new Error(`стопа ${stop + 1}: не померить коробки`);
  const cx = oneBox.x + oneBox.width / 2;
  if (cx < groupBox.x - 1 || cx > groupBox.x + groupBox.width + 1) throw new Error(`центр стопы ${stop + 1} вне коробки шкалы`);
  const owner = await one.evaluate((node) => {
    const n = node as HTMLElement;
    const r = n.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx < 0 || cx > innerWidth || cy < 0 || cy > innerHeight) return "outside" as const;
    const el = document.elementFromPoint(cx, cy);
    return el !== null && n.contains(el) ? ("self" as const) : ("other" as const);
  });
  if (owner === "outside") throw new Error(`центр стопы ${stop + 1} вне вьюпорта — кадр снят бы был вслепую`);
  if (owner !== "self") throw new Error(`центр стопы ${stop + 1} занят не ей`);
}
await confidence.evaluate((group) => {
  (group as HTMLElement).scrollLeft = 0;
});
await confidence.screenshot({ path: join(out, "14-confidence-scale-375.png") });
ok(`шкала — одна строка из ${boxes.length} сегментов ≥44px на 375px`);
// Карточка на 375 в обеих темах: свежие страницы с явной темой.
await snapTheme("28-card-375-dark.png", { wait: ".feed .entry", width: 375, height: 812, selector: "article.check-card", openLesson: "Ряды" });
await snapTheme("29-card-375-light.png", { wait: ".feed .entry", width: 375, height: 812, selector: "article.check-card", openLesson: "Ряды" });
ok("карточка снята на 375 в обеих темах (свежие страницы, matchMedia сверена)");
await page.setViewportSize({ width: 1280, height: 900 });

await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const audit = await page.evaluate(async () =>
  await (window as unknown as { axe: { run(el: Element, opts: object): Promise<{ violations: { id: string; nodes: unknown[] }[] }> } })
    .axe.run(document, { resultTypes: ["violations"] }),
);
if (audit.violations.length > 0) {
  console.log(JSON.stringify(audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => { const node = n as unknown as { target: string[]; failureSummary?: string }; return { target: node.target, why: node.failureSummary }; }) })), null, 2));
  throw new Error("axe нашёл замечания");
}
ok("axe: 0 замечаний на экране урока с открытой карточкой");

await snapTheme("09-card-wrong-dark.png", { wait: ".feed .entry", selector: "article.check-card", hasText: "второй заход", openLesson: "Ряды" });
await snapTheme("09b-card-wrong-light.png", { wait: ".feed .entry", selector: "article.check-card", hasText: "второй заход", openLesson: "Ряды" });
await snapTheme("06-card-states-dark.png", { wait: ".feed .entry", openLesson: "Ряды" });
await snapTheme("07-card-states-light.png", { wait: ".feed .entry", openLesson: "Ряды" });
ok("карточки сняты в обеих темах (свежие страницы, matchMedia сверена)");

// ---- Обход карточки в четырёх состояниях (item 98, мера 3). ----
// Merolac: Recorder на focusin + MutationObserver — «Tab + activeElement»
// недосчитывает стопы, когда стрелки roving-групп съедают табы.
await page.evaluate(() => {
  const w = window as unknown as { __focusStops?: string[] };
  if (w.__focusStops !== undefined) return;
  const rec: string[] = [];
  w.__focusStops = rec;
  let current: Element | null = null;
  let timer = 0;
  const labelOf = (el: Element): string => {
    const e = el as HTMLElement;
    const name = e.getAttribute("aria-label") ?? e.textContent?.replace(/\s+/g, " ").trim().slice(0, 40) ?? "";
    return `${e.tagName.toLowerCase()}[${e.getAttribute("role") ?? ""}] ${name}`.trim();
  };
  const record = () => {
    if (current !== null && current !== document.body && rec[rec.length - 1] !== labelOf(current)) rec.push(labelOf(current));
  };
  addEventListener("focusin", (event) => {
    const next = event.target as Element;
    if (next === current) return;
    record();
    current = next;
    clearTimeout(timer);
    timer = setTimeout(() => {
      record();
      current = null;
    }, 300);
  });
  new MutationObserver(() => record()).observe(document.documentElement, { subtree: true, childList: true });
});
const walkStops = async (label: string, tabs: number): Promise<string[]> => {
  const before = await page.evaluate(() => ((window as unknown as { __focusStops?: string[] }).__focusStops ?? []).length);
  for (let i = 0; i < tabs; i += 1) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(330); // Merolac пишет с порогом устояния 300 мс
    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      return el !== null && el !== document.body && el.matches(":focus-visible");
    });
    if (!ring) throw new Error(`${label}: останов без :focus-visible: ${await page.evaluate(() => {
      const el = document.activeElement;
      return el === null ? "<null>" : `${el.tagName.toLowerCase()}.${el.getAttribute("aria-label") ?? el.className?.toString().slice(0, 30) ?? ""}`;
    })}`);
  }
  const stops = await page.evaluate((from) => [...((window as unknown as { __focusStops?: string[] }).__focusStops ?? [])].slice(from), before);
  console.log(`${label}: ${JSON.stringify(stops)}`);
  return stops;
};

await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Обходы" }).click();
const sweepCard = page.locator("article.check-card", { hasText: SWEEP_STEM });
await sweepCard.waitFor();
const sweepRadio = () => sweepCard.locator('[role="radiogroup"]').first().locator('[role="radio"]').first().evaluate((n) => n.focus());
const fromTop = () => page.getByRole("button", { name: "К списку уроков" }).evaluate((n) => n.focus());

// Состояние «не выбран»: отправить нечего — «ответить» вне обхода, «не знаю» в нём.
await fromTop();
const stOpen = await walkStops("обход карточки · не выбран", 7);
if (!stOpen.some((d) => /Не знаю/i.test(d))) throw new Error("«не знаю» пропала из обхода неотвеченной карточки");
if (stOpen.some((d) => /Ответить/i.test(d))) throw new Error("«ответить» в обходе, когда отправлять нечего");

// Состояние «выбран»: вариант + стоп уверенности — «ответить» появляется в обходе.
await sweepRadio();
await page.keyboard.press("Enter");
await sweepCard.locator('[role="radiogroup"][aria-label="уверенность"] [role="radio"]').first().evaluate((n) => n.focus());
await page.keyboard.press("Enter");
await fromTop();
const stChosen = await walkStops("обход карточки · выбран", 7);
if (!stChosen.some((d) => /Ответить/i.test(d))) throw new Error("с выбором и уверенностью «ответить» не встала в обход");

// Состояние «pending»: ответ в пути — кнопки ушли, фокус живёт в поле «Сказать».
await page.route("**/api/**/answer**", (route) => {
  setTimeout(() => void route.fallback(), 1200);
});
await sweepCard.getByRole("button", { name: "Ответить" }).evaluate((n) => n.focus());
await page.keyboard.press("Enter");
await page.waitForTimeout(250);
const pendingFocus = await page.evaluate(() => document.activeElement?.id ?? "");
if (pendingFocus !== "say-field") throw new Error(`на pending фокус уехал: ${pendingFocus || "<body>"}`);
// На pending кнопка не размонтируется, а инвалидится — фокус с неё всё равно
// уходит, и обход её не видит. Проверка: disabled + вне списка остановов.
if (await sweepCard.getByRole("button", { name: "Ответить" }).evaluate((n) => n.hasAttribute("disabled")) === false)
  throw new Error("на pending кнопка «Ответить» осталась активной");
// На pending всё карточное инвалидно — в обходе остаются только поле и «Сказать».
const stPending = await walkStops("обход карточки · pending", 1);
if (stPending.some((d) => /Ответить/i.test(d))) throw new Error("на pending «ответить» всё ещё в обходе");

// Состояние «вердикт»: карточка — эхо, кнопок ответа нет.
await sweepCard.locator(".card-verdict").waitFor({ timeout: 20_000 });
await page.unroute("**/api/**/answer**");
await page.getByRole("button", { name: "К списку уроков" }).evaluate((n) => n.focus());
const stVerdict = await walkStops("обход карточки · вердикт", 3);
if (stVerdict.some((d) => /Ответить|Не знаю/i.test(d))) throw new Error("после вердикта кнопки ответа остались в обходе");
ok("обход карточки: 4 состояния списком остановов, на pending активен say-field");

await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Ряды" }).click();
await page.locator("article.check-card").last().waitFor();

// ---- The teacher's turn: growth, stop, refusal at the button, retry. ----
const pulse = page.getByText("учитель говорит…");
const liveLength = () =>
  page.evaluate(() => (document.querySelector(".live-text")?.textContent ?? "").length);

await page.fill("#say-field", "объясни по частям");
await page.getByRole("button", { name: "Сказать" }).click();
await pulse.waitFor();
await page.waitForFunction(() => (document.querySelector(".live-text")?.textContent ?? "").length > 0);
await shot("10-teacher-turn-a.png");
const firstLen = await liveLength();
await page.waitForTimeout(500);
await shot("11-teacher-turn-b.png");
const secondLen = await liveLength();
if (!(secondLen > firstLen)) throw new Error(`текст хода не дорастает: ${firstLen} → ${secondLen}`);
ok(`ход дорастает дельтами (${firstLen} → ${secondLen} знаков между кадрами)`);
if (await page.locator(".check-card button:enabled").count() > 0) throw new Error("карточка активна во время хода");
ok("на время хода кнопки карточек отключены");
await pulse.waitFor({ state: "detached", timeout: 15000 });
if (!(await page.textContent("body"))?.includes("важнее тишины")) throw new Error("цельный ответ не встал в ленту");
ok("окончание хода: целиком записанная реплика в ленте");

// Stop: the button the learner pressed turns into «стоп» and cuts the visible
// turn; the stop itself becomes a lesson event the feed then shows.
await page.fill("#say-field", "а теперь останови");
await page.getByRole("button", { name: "Сказать" }).click();
await page.waitForFunction(() => (document.querySelector(".live-text")?.textContent ?? "").length > 0);
await page.getByRole("button", { name: "стоп" }).click();
await pulse.waitFor({ state: "detached", timeout: 8000 });
try {
  await page.getByText("ход остановлен").waitFor({ timeout: 5000 });
} catch {
  const tail = db.prepare("select type, payload from event where session_id = ? order by seq desc limit 5").all(short.id) as { type: string; payload: string }[];
  console.log("хвост ленты:", JSON.stringify(tail));
  throw new Error("остановка не записана в ленту");
}
await page.locator(".composer").scrollIntoViewIfNeeded();
await page.screenshot({ path: join(out, "12-teacher-stopped.png") });
ok("стоп прервал видимый ход, событие обрыва видно в ленте");

// Refusal: the model breaks mid-stream. The server's words stand at the button
// with «повторить ход»; the feed keeps the old piece (stale), nothing vanishes.
await page.fill("#say-field", "а теперь порвись");
await page.getByRole("button", { name: "Сказать" }).click();
try {
  await page.getByText(/учитель не ответил/).waitFor({ timeout: 15000 });
} catch {
  console.log("тело экрана:", (await page.textContent("body"))?.slice(-400));
  const tail = db.prepare("select type from event where session_id = ? order by seq desc limit 4").all(short.id) as { type: string }[];
  console.log("хвост:", tail.map((r) => r.type).join(","));
  throw new Error("отказ не показался");
}
if ((await page.locator(".feed .entry").count()) === 0) throw new Error("лента пропала при отказе");
if (!(await page.textContent("body"))?.includes("важнее тишины")) throw new Error("старая лента исчезла при отказе");
// The composer corner is the story here: the refusal sits where the button was.
await page.locator(".composer").scrollIntoViewIfNeeded();
await page.screenshot({ path: join(out, "13-turn-refused.png") });
ok("отказ у кнопки с «повторить ход», лента осталась (stale)");
await page.getByRole("button", { name: "повторить ход" }).click();
await page.getByText("Ход сложился.").waitFor({ timeout: 15000 });
ok("«повторить ход» работает: учитель ответил");

// The turn stopped at the limit: the feed's «предел хода» gains a line with
// «продолжить», and pressing it is one more turn from the transcript as is.
appendEvent(db, { sessionId: short.id, type: "limit_hit", actor: "server", payload: { limit: "tool_calls", tool_calls: 8, context_tokens: null } });
// Back to the list and in again — events reload without a page.reload()
// (which would wash out the axe tag injected for the prose audit).
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByText("предел хода", { exact: true }).waitFor();
if ((await page.getByText("Учитель остановился на пределе хода.").count()) === 0)
  throw new Error("строка о пределе не появилась");
await shot("19-limit-continue.png");
await page.getByRole("button", { name: "продолжить" }).click();
await pulse.waitFor();
if ((await page.getByRole("button", { name: "продолжить" }).count()) > 0)
  throw new Error("кнопка «продолжить» не спряталась на время хода");
await pulse.waitFor({ state: "detached", timeout: 15000 });
if ((await page.getByRole("button", { name: "продолжить" }).count()) > 0)
  throw new Error("«продолжить» висит после того, как учитель заговорил");
ok("предел хода: строка с «продолжить» есть, ход идёт, строка гаснет после реплики");

// FAIL-1 (probe): the single submit button must never go dark, or focus falls
// to <body> and «стоп» arrives un-focused. The same node survives the whole
// say→stop→say cycle; the learner keeps the focus they already placed.
await page.fill("#say-field", "фокус не отпускай");
const submit = page.getByRole("button", { name: "Сказать" });
await submit.focus();
await page.keyboard.press("Enter");
await page.getByRole("button", { name: "стоп" }).waitFor();
const focusOnStop = await page.evaluate(() => {
  const el = document.activeElement;
  return { tag: el?.tagName, text: el?.textContent };
});
if (focusOnStop.tag !== "BUTTON" || focusOnStop.text !== "стоп")
  throw new Error(`фокус потерялся на переходе Сказать→стоп: ${JSON.stringify(focusOnStop)}`);
await page.getByRole("button", { name: "стоп" }).click();
await pulse.waitFor({ state: "detached", timeout: 8000 });
await page.waitForTimeout(200);
const focusAfter = await page.evaluate(() => document.activeElement?.tagName);
if (focusAfter !== "BUTTON") throw new Error(`после конца хода фокус не на кнопке: ${focusAfter}`);
ok("фокус живёт через Сказать→стоп→Сказать (кнопка не гаснет)");

// FAIL-2 (probe): two clicks in one tick must not start two turns. The ref
// guard flips before the first await, so the second click is a no-op.
const sayBefore = (db.prepare("select count(*) as n from event where session_id = ? and type = 'say'").get(short.id) as { n: number }).n;
await page.fill("#say-field", "двойной клик — это один ход");
const sayBtn = page.getByRole("button", { name: "Сказать" });
await Promise.all([sayBtn.click(), sayBtn.click()]);
await page.waitForTimeout(1500);
const sayAfter = (db.prepare("select count(*) as n from event where session_id = ? and type = 'say'").get(short.id) as { n: number }).n;
if (sayAfter - sayBefore !== 1) throw new Error(`двойной клик породил ${sayAfter - sayBefore} реплики вместо одной`);
ok("двойной клик в один тик — ровно один ход");
await page.getByText(/учитель не ответил|Ход|сформулируй|останов/i).first().waitFor({ timeout: 8000 }).catch(() => {});


await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Долгий разговор" }).click();
await page.getByRole("listitem").first().waitFor();
const shown = await page.getByRole("listitem").count();
const more = page.getByRole("button", { name: /Показать ещё/ });
console.log(`лента 520 записей: показано ${shown}, кнопка «показать ещё» видна: ${await more.isVisible()}`);
if (shown !== 100) throw new Error(`окно ленты сломалось: ${shown}`);
await shot("03-feed-520.png");

// Шаг B2: «Показать ещё» без прыжка — кадр до и кадр после, а прыжок — число.
// Оба кадра на одной и той же позиции: та же страница урока, тот же вьюпорт,
// отсчёт — от первой записи на экране. Тема на кадр — свежая страница (практика B1).
for (const scheme of ["dark", "light"] as const) {
  let jumpPx = Number.NaN;
  let markText = "";
  const openLongFeed = async (p: Page) => {
    await p.getByRole("button", { name: "Долгий разговор" }).click();
    await p.getByRole("listitem").first().waitFor();
    if ((await p.getByRole("listitem").count()) !== 100) throw new Error(`окно ленты сломалось (${scheme})`);
  };
  await snapTheme(`30-more-before-${scheme}.png`, { at: openLongFeed, fullPage: false });
  await snapTheme(
    `31-more-after-${scheme}.png`,
    { at: async (p) => {
      await openLongFeed(p);
      // Узел-хендел: тот же DOM-узел до и после, не его текст.
      const mark = await p.evaluate(() => {
        for (const el of document.querySelectorAll(".feed > li")) {
          const r = el.getBoundingClientRect();
          if (r.bottom > 0 && r.top < window.innerHeight) {
            el.setAttribute("data-lth-jump", "1");
            return { text: (el.textContent ?? "").slice(0, 30), top: Math.round(r.top) };
          }
        }
        return null;
      });
      if (mark === null) throw new Error(`на экране нет записи ленты (${scheme}) — мерить нечего`);
      markText = mark.text;
      await p.getByRole("button", { name: /Показать ещё/ }).first().click();
      await p.waitForFunction(() => document.querySelectorAll(".feed > li").length >= 200, null, { timeout: 5_000 });
      const after = await p.evaluate(() => {
        const el = document.querySelector("[data-lth-jump]");
        return el === null ? null : Math.round(el.getBoundingClientRect().top);
      });
      jumpPx = after === null ? Number.NaN : Math.abs(after - mark.top);
    },
      fullPage: false },
  );
  console.log(`лента 520 (${scheme}): сдвиг видимой записи «${markText}…» после «Показать ещё» — ${String(jumpPx)} px`);
  if (!(jumpPx <= 1)) throw new Error(`лента прыгает (${scheme}): ${String(jumpPx)} px > 1`);
}
console.log("после нажатия: окно выросло до 200, видимая запись не сдвинулась");

// ---- Проза и рейл (design/wave2-rail): разметка живёт элементами. ----
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Энтропия: лекция" }).click();
// Речь длиннее порога — она свёрнута; предпросмотр не должен таить синтаксис.
const proseSummary = page.locator("details.speech > summary");
await proseSummary.waitFor();
const previewLine = (await proseSummary.textContent()) ?? "";
if (previewLine.includes("**") || previewLine.includes("$")) throw new Error(`в предпросмотре синтаксис: ${previewLine.slice(0, 80)}`);
await proseSummary.click();
await page.getByRole("heading", { name: "Второе начало одним взглядом" }).waitFor();
if ((await page.locator("table").count()) !== 1) throw new Error("таблица не собралась элементами");
const tableHolds = await page.evaluate(() => {
  const box = document.querySelector(".table-scroll");
  const speech = document.querySelector(".speech");
  if (box === null || speech === null) return false;
  return box.scrollWidth > box.clientWidth && box.getBoundingClientRect().width <= speech.getBoundingClientRect().width + 1;
});
if (!tableHolds) throw new Error("шестиколонная таблица не скроллится внутри блока (или рвёт 70ch)");
if ((await page.locator(".frac").count()) < 2) throw new Error("дроби не собраны в атомы");
if ((await page.getByText("набрал как есть", { exact: false }).count()) === 0) throw new Error("отказ набора формулы не подписан");
if ((await page.getByText("warpcore", { exact: false }).count()) === 0) throw new Error("исходник отказной формулы не показан");
const proseAudit = await page.evaluate(async () =>
  await (window as unknown as { axe: { run(el: Element, opts: object): Promise<{ violations: { id: string; nodes: unknown[] }[] }> } })
    .axe.run(document, { resultTypes: ["violations"] }),
);
if (proseAudit.violations.length > 0) {
  console.log(JSON.stringify(proseAudit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => { const node = n as unknown as { target: string[] }; return node.target; }) })), null, 2));
  throw new Error("axe нашёл замечания на prose-состоянии");
}
await snapTheme("15-prose-light.png", { wait: ".prose", openLesson: "Энтропия: лекция", openSpeech: true });

// Шаг B2: свёрнутая и раскрытая реплики — отдельными кадрами, тема на кадр —
// свежая страница (практика B1). Предпросмотр свёрнутого — только слова.
for (const scheme of ["dark", "light"] as const) {
  await snapTheme(
    `32-speech-folded-${scheme}.png`,
    { at: async (p) => {
      await p.getByRole("button", { name: "Энтропия: лекция" }).click();
      const summary = p.locator("details.speech > summary");
      await summary.waitFor();
      const preview = (await summary.textContent()) ?? "";
      if (preview.includes("**") || preview.includes("$")) throw new Error(`в предпросмотре синтаксис (${scheme}): ${preview.slice(0, 80)}`);
      if (await p.locator("details.speech[open]").count() !== 0) throw new Error(`реплика открыта при открытии урока (${scheme})`);
    } },
  );
  await snapTheme(
    `33-speech-unfolded-${scheme}.png`,
    { at: async (p) => {
      await p.getByRole("button", { name: "Энтропия: лекция" }).click();
      const summary = p.locator("details.speech > summary");
      await summary.waitFor();
      await summary.click();
      await p.getByRole("heading", { name: "Второе начало одним взглядом" }).waitFor();
      await p.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
      const audit = await p.evaluate(async () =>
        await (window as unknown as { axe: { run(el: Element, opts: object): Promise<{ violations: { id: string }[] }> } })
          .axe.run(document, { resultTypes: ["violations"] }),
      );
      if (audit.violations.length > 0) {
        throw new Error(`axe на раскрытой реплике (${scheme}): ${audit.violations.map((v) => v.id).join(", ")}`);
      }
    } },
  );
}
await page.locator("aside.side").screenshot({ path: join(out, "16-rail-plan.png") });
await snapTheme("17-prose-dark.png", { wait: ".prose", openLesson: "Энтропия: лекция", openSpeech: true });
const railNodes = page.locator(".rail-node");
if ((await railNodes.count()) !== 12) throw new Error(`в рейле ${(await railNodes.count())} узлов, ждали 12`);
if ((await page.locator(".rail-node.now").count()) !== 1) throw new Error("текущий узел не один");
if ((await page.locator(".rail-node.now .rail-why").count()) !== 1) throw new Error("у текущего узла нет строки «зачем»");
if ((await page.locator(".rail-held li").count()) !== 14) throw new Error("удержанное не доехало в рейл");
if ((await page.content()).includes("ЭТАЛОН-НЕ-НАРУЖУ")) throw new Error("эталон протёк в prose-экран");
ok("проза: таблица скроллится в блоке, дробь — атом, отказ формулы виден; рейл: 12 узлов, why, 14 удержанных; axe 0");

// 375px: рейл — свёрнутая строка над лентой, разворачивается на всю ширину.
await page.setViewportSize({ width: 375, height: 780 });
await page.reload();
await page.getByRole("button", { name: "Энтропия: лекция" }).click();
await page.locator("details.speech > summary").click();
await page.getByRole("heading", { name: "Второе начало одним взглядом" }).waitFor();
const railOpen = await page.evaluate(() => (document.querySelector(".rail") as HTMLDetailsElement | null)?.open ?? null);
if (railOpen !== false) throw new Error("на 375 рейл раскрыт по умолчанию");
const summaryText = await page.locator(".rail-summary").textContent();
if (!summaryText?.includes("план: 12 узлов · удержано: 14")) throw new Error(`строка рейла не та: ${summaryText}`);
await page.locator(".rail-summary").click();
await page.locator(".rail-held li").first().waitFor();
await shot("18-rail-375-open.png");
const narrowHolds = await page.evaluate(() => {
  const box = document.querySelector(".table-scroll");
  return box !== null && box.scrollWidth > box.clientWidth;
});
if (!narrowHolds) throw new Error("на 375 таблица не скроллится внутри блока");
await page.setViewportSize({ width: 1280, height: 900 });
await page.reload();
await page.getByRole("button", { name: "Энтропия: лекция" }).click();
await page.locator("details.speech > summary").waitFor();
ok("375: рейл свёрнут в строку, разворот на всю ширину, таблица скроллится");

// ---- Карта графа (Этап 3b): пустой → расставленный → узел → поиск; axe везде. ----
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Граф", exact: true }).click();
// Узлы ещё не расставлены — карта честно говорит «графа пока нет», а не пустой canvas.
await page.locator(".empty-map p").waitFor();
await shot("20-graph-empty.png");
const emptyCensus = await page.textContent(".census");
if (!emptyCensus?.includes("из 0")) throw new Error(`счётчик пустой карты врёт: ${emptyCensus}`);
ok("карта: ни одного расставленного узла — честная пустота и нулевой счётчик");

// Уроки для цвета: шесть свежих (крашеные), «Давний» — вне палитры.
const sesForMap = createSession(db, { title: "Рычаги и блоки", now: () => new Date(Date.now() + 600_000) }).id;
const sesElder = createSession(db, { title: "Давний урок", now: () => new Date("2020-01-01T00:00:00Z") }).id;
// Заголовки уроков — свободный текст без лимита: два длинных проверяют, что
// легенда их держит, а не растягивается на полэкрана.
const longTitle = "Урок про рычаги блоки и свободный заголовок, который сочиняют прямо в форме, вот он длинный";
for (let i = 0; i < 6; i += 1) createSession(db, { title: i === 0 ? longTitle : i === 1 ? longTitle + " и ещё длиннее, чтобы наверняка заело строку в легенде мобильного" : `Заполнение ${i}`, now: () => new Date(Date.now() + i * 60_000) });
// 200 синтетических узлов + опора + одно открытое сомнение + узел под вопросом.
const firstSes = sesForMap;
// Ранг урока считается тем же выражением, что и миграция: фикстура честная,
// без ручного применения 007 к живой базе кадров.
const rankOf = (id: string) => (db.prepare(
  `select count(*) + 1 as r from session s2
     where s2.created_at < (select created_at from session where id = ?)
        or (s2.created_at = (select created_at from session where id = ?) and s2.id < ?)`,
).get(id, id, id) as { r: number }).r;
const insClaim = db.prepare(`insert into claim (id, session_id, text, is_root, status, "group", created_at) values (?, ?, ?, 0, ?, ?, '2026-12-01T00:00:00Z')`);
const insEdge = db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)");
const firstHeld = (db.prepare("select id from claim limit 1").get() as { id: string }).id;
db.exec("begin");
// «Под вопросом» рождается инструментом, не SQL-вставкой: иначе нарушается
// инвариант «question ⇔ открытое сомнение».
insClaim.run("cl_shot_q", sesForMap, "узел под вопросом", "ok", rankOf(sesForMap));
insEdge.run("cl_shot_q", firstHeld);
insClaim.run("cl_shot_doubt", sesForMap, "энтропия сомнительная", "ok", rankOf(sesForMap));
for (let i = 0; i < 200; i += 1) {
  insClaim.run(`cl_syn${i}`, firstSes, `узел синтетики ${i} про энтропию`, "ok", rankOf(firstSes));
  insEdge.run(`cl_syn${i}`, i % 8 === 0 ? firstHeld : `cl_syn${Math.max(0, Math.floor(i / 2))}`);
}
const elderRank = rankOf(sesElder);
for (let i = 0; i < 12; i += 1) insClaim.run(`cl_elder${i}`, sesElder, `узел давнего ${i}`, "ok", elderRank);
db.exec("commit");
openContradiction(db, { sessionId: sesForMap, claimId: "cl_shot_doubt", againstClaimId: firstHeld, evidence: "в ответах: ученик спутал множество и состояние" });
openContradiction(db, { sessionId: sesForMap, claimId: "cl_shot_doubt", againstClaimId: "cl_shot_q", evidence: "в ответах: усомнился в самом существовании узла" });
const laid = layoutGraph(db);
if (laid.placed < 202) throw new Error(`раскладка расставила ${laid.placed} — мало`);

await page.reload();
await page.getByRole("button", { name: "Граф", exact: true }).click();
await page.locator("g.node").first().waitFor();
const census = await page.textContent(".census");
if (!census?.match(/отрисовано \d+ из 2(2[5-9]|3[0-2]) узлов/)) throw new Error(`счётчик не про тот граф: ${census}`);
await snapTheme("21-graph-200-dark.png", { wait: ".legend", toMap: true });
await snapTheme("22-graph-200-light.png", { wait: ".legend", toMap: true });
ok(`карта: ${census?.split(" ·")[0]} в обеих темах`);
// Пин Tab-достижимости (форма Sentry, A/B на двух ветках): клик «Граф» оставляет
// фокус на кнопке — с неё не больше трёх Tab до svg-узла графа с видимым кольцом.
let nodeTab: "ring" | "no-ring" | null = null;
for (let i = 0; i < 3; i += 1) {
  await page.keyboard.press("Tab");
  nodeTab = await page.evaluate(() => {
    const el = document.activeElement;
    if (el === null || el.tagName.toLowerCase() !== "g" || el.getAttribute("role") !== "button") return null;
    const style = getComputedStyle(el);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 ? "ring" : "no-ring";
  });
  if (nodeTab !== null) break;
}
if (nodeTab === null) throw new Error("за 3 Tab после клика «Граф» не встал на узел карты");
if (nodeTab !== "ring") throw new Error("узел карты достигнут Tab'ом, но кольца :focus-visible нет");
// Закрытая панель — не регрессия: на свежей загрузке без клика узлов в DOM нет.
{
  const fresh = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await fresh.goto(address, { waitUntil: "load" });
  await fresh.getByRole("listitem").first().waitFor();
  const closed = await fresh.locator("g.node").count();
  await fresh.close();
  if (closed !== 0) throw new Error(`на свежей загрузке в DOM ${closed} узлов карты без открытия панели`);
}
ok("карта: узел достижим за ≤3 Tab с кольцом; закрытая панель пуста на свежей загрузке");
// Цвет = урок: свежий урок крашеный, давний — нейтральный, легенда названа.
const strokeOf = (id: string) => page.evaluate((nodeId) => {
  const node = document.querySelector(`g.node[data-id="${nodeId}"] circle.body`);
  return node === null ? null : getComputedStyle(node).stroke;
}, id);
const freshStroke = await strokeOf("cl_syn0");
const elderStroke = await strokeOf("cl_elder0");
if (freshStroke === null || elderStroke === null) throw new Error("узлов карты нет на экране");
const mutedStroke = await page.evaluate(() => {
  const probe = document.createElement("div");
  probe.style.color = "var(--muted)";
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
});
if (elderStroke !== mutedStroke) throw new Error(`давний урок не нейтральным токеном: ${elderStroke} ≠ ${mutedStroke}`);
if (freshStroke === elderStroke) throw new Error("свежий урок не отличается от давнего — цвет не урок");
const ariaElder = await page.getAttribute('g.node[data-id="cl_elder0"]', "aria-label");
if (!ariaElder?.includes("Давний урок") || !ariaElder.includes("вне шести последних")) throw new Error(`aria давнего узла лжёт: ${ariaElder}`);
const legendText = await page.textContent(".legend");
if (!legendText?.includes("Рычаги и блоки")) throw new Error("легенда не называет свежий урок");
if (legendText?.includes("Давний")) throw new Error("давний урок залез в легенду палитры");
await page.getByRole("button", { name: "← к карте" }).click().catch(() => undefined);
ok("карта: цвет = урок (давний нейтрален и назван в aria, легенда знает шесть свежих)");

// Корень графа (первый по x,y в окне) обязан быть кликабелен, а не прятаться
// под полосой поиска: elementFromPoint в центр круга возвращает именно его.
const rootClickable = async (tag: string) => {
  const first = page.locator("g.node").first();
  const id = await first.getAttribute("data-id");
  const boxN = await first.locator("circle.body").boundingBox();
  if (boxN === null) throw new Error(`узел корня не на экране (${tag})`);
  const hitId = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x as number, y as number);
    return el?.closest?.("g.node")?.getAttribute("data-id") ?? null;
  }, [boxN.x + boxN.width / 2, boxN.y + boxN.height / 2] as [number, number]);
  if (hitId !== id) {
    const what = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x as number, y as number);
      if (!el) return "null";
      const rects = ["map-wrap", "find", "map-canvas"].map((cls) => {
        const node = document.querySelector(`.${cls}`);
        return `${cls}:${node ? JSON.stringify(node.getBoundingClientRect().toJSON()) : "нет"}`;
      }).join(" ");
      return `${el.tagName}.${el.getAttribute("class") ?? ""} @ ${rects}`;
    }, [boxN.x + boxN.width / 2, boxN.y + boxN.height / 2] as [number, number]);
    throw new Error(`клик по корню достаётся не ему (${tag}): id=${id} бок=${JSON.stringify(boxN)} попали=${what}`);
  }
};
await rootClickable("вид по умолчанию, 1280");
// .hud не ест правый край: узел в полосе hud (или правый край канвы, когда
// полоса пуста) обязан получать свой собственный клик — elementFromPoint центра.
const edgeProbe = async (tag: string) => {
  const result = await page.evaluate(() => {
  const canvas = document.querySelector(".map-canvas");
  const hud = document.querySelector(".hud");
  if (canvas === null || hud === null) return "нет канвы или hud";
  const r = canvas.getBoundingClientRect();
  const band = hud.getBoundingClientRect();
  const centers = [...document.querySelectorAll("g.node")]
    .map((n) => {
      const b = n.getBoundingClientRect();
      return { node: n, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    })
    .filter((c) => c.cx >= r.left && c.cx <= r.right && c.cy >= r.top && c.cy <= r.bottom);
  if (centers.length === 0) return "нет узлов в канве";
  const inBand = centers.filter((c) => c.cy >= band.top && c.cy <= band.bottom && c.cx >= band.left - 40);
  const probe = (inBand.length > 0 ? inBand : centers).reduce((a, b) => (b.cx > a.cx ? b : a));
  const top = document.elementFromPoint(probe.cx, probe.cy);
  const hit = top && "closest" in top ? top.closest("g.node") : null;
  const id = probe.node.getAttribute("data-id");
  return hit !== null && hit.getAttribute("data-id") === id
    ? `ok${inBand.length > 0 ? " (узел в полосе hud)" : " (правый край, полоса hud пуста)"}`
    : `клик узла у правого края достаётся не ему: id=${id}, попали=${top === null ? "null" : `${top.nodeName}.${top instanceof HTMLElement ? top.className : ""}`}`;
  });
  if (!result.startsWith("ok")) throw new Error(`${tag}: ${result}`);
  ok(`карта: .hud не перекрывает канву (${tag}) — ${result}`);
};
await edgeProbe("вид по умолчанию, 1280");
// Мерка механизма: канва отступена вправо за полосу hud — узлы физически
// не заводятся под кнопки (иначе элемент под центром узла — кнопка).
const canvasInset = await page.evaluate(() => {
  const svg = document.querySelector("svg.map");
  const hud = document.querySelector(".hud");
  if (svg === null || hud === null) return "нет канвы или hud";
  const gap = hud.getBoundingClientRect().left - svg.getBoundingClientRect().right;
  return gap >= 0 ? `ok (зазор ${Math.round(gap)}px)` : `канва залезает под hud на ${Math.round(-gap)}px`;
});
if (!canvasInset.startsWith("ok")) throw new Error(canvasInset);
ok(`карта: канва отступена от полосы hud — ${canvasInset}`);
await page.getByRole("button", { name: "показать весь граф" }).click();
await page.waitForTimeout(700);
await rootClickable("после ⤢ fit, 1280");
await edgeProbe("после ⤢ fit, 1280");
ok("карта: корень кликабелен в дефолтном виде и после fit — полоса поиска его не накрывает");

// Поиск ведёт к узлу — и заодно открывает экран с шатающим и основанием.
await page.fill(".find input", "энтропия сомнительная");
await page.locator("#map-hits li button").first().waitFor();
await page.locator("#map-hits li button").first().click();
await page.locator(".node-view h2").waitFor();
if (!(await page.textContent(".node-view"))?.includes("ученик спутал")) throw new Error("основание сомнения не доехало в экран узла");
await shot("23-node-view.png");
ok("карта: поиск ведёт к узлу, экран показывает шатающего с основанием");

// Escape в поле — очищает поле, колонка узла при этом не угоняется.
await page.locator("g.node").first().focus();
await page.keyboard.press("Enter");
await page.locator(".node-view h2").waitFor();
await page.locator(".find input").fill("энтропия");
await page.locator("#map-hits li button").first().waitFor();
await page.locator(".find input").press("Escape");
if ((await page.inputValue(".find input")) !== "") throw new Error("Escape не очистил поле поиска");
if (await page.locator(".node-view").count() === 0) throw new Error("Escape в поле поиска угнал колонку узла");
const focusStays = await page.evaluate(() => document.activeElement?.classList.contains("vh") ? "skip" : document.activeElement === document.querySelector(".find input"));
if (!focusStays) throw new Error("Escape в поле увёл фокус из поля");
await page.getByRole("button", { name: "← к карте" }).click();

// Промах поиска — отдельная строка статуса, а не пустой список.
await page.fill(".find input", "момент импульса");
await page.locator('p[role="status"].none').waitFor();
await shot("24-search-nothing.png");
ok("карта: поиск ведёт к узлу, промах назван строкой-статусом");

// Клавиатура: Tab до узла, Enter открывает, Esc закрывает.
await page.locator("g.node").first().focus();
await page.keyboard.press("Enter");
await page.locator(".node-view h2").waitFor();
const focusInColumn = await page.evaluate(() => {
  const view = document.querySelector(".node-view");
  return view !== null && view.contains(document.activeElement);
});
if (!focusInColumn) throw new Error("после Enter фокус уехал из колонки узла");
const nodeId = await page.evaluate(() => document.activeElement?.closest(".node-view") !== null);
if (!nodeId) throw new Error("фокус не в колонке");
await page.keyboard.press("Escape");
await page.locator(".node-view").waitFor({ state: "detached" });
const focusReturned = await page.evaluate(() => document.activeElement?.classList.contains("node") ?? false);
if (!focusReturned) throw new Error("после закрытия фокус не вернулся на узел");
ok("карта: Enter ведёт фокус в колонку, Esc возвращает его на узел");

// Drag мышью: отпускание обязано уйти PATCH'ем и остаться в базе.
// Цель — узел, который реально под курсором в середине канвы: элемент под центром
// и есть draggable-кандидат, никаких предположений о том, что доехало до вьюпорта.
await page.getByRole("button", { name: "показать весь граф" }).click();
await page.waitForTimeout(700);
const centerId = await page.evaluate(() => {
  const canvas = document.querySelector(".map-canvas");
  if (canvas === null) return null;
  const r = canvas.getBoundingClientRect();
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  let best: string | null = null;
  let bestD = Infinity;
  for (const node of Array.from(document.querySelectorAll("g.node"))) {
    const b = node.getBoundingClientRect();
    if (b.x < r.x || b.y < r.y || b.right > r.right || b.bottom > r.bottom) continue;
    const d = Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
    if (d < bestD) { bestD = d; best = node.getAttribute("data-id"); }
  }
  return best;
});
if (centerId === null) throw new Error("ни один узел не виден целиком — drag нечего тащить");
const targetId = centerId;
const target = page.locator(`g.node[data-id="${targetId}"]`);
await target.waitFor();
const nodeId2 = targetId;
const before = (db.prepare("select x, y from claim where id = ?").get(nodeId2) as { x: number; y: number });
const box2 = await target.boundingBox();
if (box2 === null) throw new Error("узел не на экране");
const patchSeen = page.waitForResponse(
  (res) => res.url().includes(`/api/graph/node/${nodeId2}/position`) && res.request().method() === "PATCH",
);
await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
await page.mouse.down();
await page.mouse.move(box2.x + box2.width / 2 + 90, box2.y + box2.height / 2 + 40, { steps: 6 });
await page.mouse.up();
const patchRes = await patchSeen;
if (patchRes.status() !== 200) throw new Error(`PATCH позиции ответил ${patchRes.status()}`);
const patchBody = patchRes.json() as Promise<{ ok?: boolean }>;
await patchBody;
await page.waitForTimeout(400);
const after = (db.prepare("select x, y from claim where id = ?").get(nodeId2) as { x: number; y: number });
if (after.x === before.x && after.y === before.y) throw new Error("узел уехал глазами и вернулся базой");
await shot("26-graph-drag.png");
ok(`карта: drag сохранён (узел ${before.x},${before.y} → ${after.x},${after.y})`);

// Пан в пустоту над живым графом: не «графа нет», а «в этой части нет» — и HUD кликает.
const wrap = await page.locator(".map-wrap").boundingBox();
if (wrap === null) throw new Error("полотна нет");
// Паним вправо-вправо, пока мир не уедет за левый край узлов (столбцы частые — одного рывка мало).
let elsewhere = "";
for (let pan = 0; pan < 8; pan += 1) {
  await page.mouse.move(wrap.x + 12, wrap.y + wrap.height - 12);
  await page.mouse.down();
  await page.mouse.move(wrap.x + 12, wrap.y + wrap.height - 612, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  elsewhere = (await page.textContent("body")) ?? "";
  if (elsewhere.includes("в этой части карты узлов нет")) break;
}
if (!elsewhere.includes("в этой части карты узлов нет")) throw new Error("пустая часть живого графа соврала «графа пока нет»");
await shot("27-graph-elsewhere.png");
await page.getByRole("button", { name: "показать весь граф" }).click();
await page.locator("g.node").first().waitFor();
ok("карта: пустая часть живого графа названа частью, HUD кликабелен поверх строки");

// axe: граф с открытым узлом, обе темы.
await page.fill(".find input", "энтропия");
await page.locator("#map-hits li button").first().waitFor();
for (const scheme of ["dark", "light"] as const) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.locator("g.node").first().focus();
  await page.keyboard.press("Enter");
  await page.locator(".node-view h2").waitFor();
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const mapAudit = await page.evaluate(async () =>
    await (window as unknown as { axe: { run(el: Element, opts: object): Promise<{ violations: { id: string; nodes: unknown[] }[] }> } })
      .axe.run(document, { resultTypes: ["violations"] }),
  );
  if (mapAudit.violations.length > 0) {
    console.log(JSON.stringify(mapAudit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => { const node = n as unknown as { target: string[]; failureSummary?: string }; return { target: node.target, why: node.failureSummary }; }) })), null, 2));
    throw new Error(`axe нашёл замечания на карте (${scheme})`);
  }
}
ok("карта: axe 0 — узел открыт, выдача поиска на экране, тёмная и светлая");

// 375: карта входит в центр на 0.55×, экран узла — под картой.
await page.setViewportSize({ width: 375, height: 812 });
await page.reload();
await page.getByRole("button", { name: "Граф", exact: true }).click();
await page.locator("g.node").first().waitFor();
await page.getByRole("button", { name: "показать весь граф" }).click();
await page.waitForTimeout(700);
const phoneZoom = await page.textContent(".census");
const zoomValue = Number(/зум ([\d.]+)×/.exec(phoneZoom ?? "")?.[1] ?? "1");
if (zoomValue < 0.55) throw new Error(`на 375 зум ${zoomValue} — птичий полёт запрещён`);
// Легенда на 375: свёрнута, HUD под пальцем жив, раскрытая не накрывает канву.
const legendBox = await page.locator("details.legend").boundingBox();
const canvasBox = await page.locator(".map-canvas").boundingBox();
if (legendBox === null || canvasBox === null) throw new Error("легенды или канвы нет на 375");
if (legendBox.height > 60) throw new Error(`легенда на 375 не свёрнута: ${legendBox.height}px`);
const hudHit = await page.evaluate(() => {
  const fit = document.querySelector(".hud button[aria-label='показать весь граф']");
  if (!fit) return "кнопки ⤢ нет";
  const r = fit.getBoundingClientRect();
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return fit.contains(top) || top === fit ? "ok" : `над ⤢ лежит ${top?.nodeName}.${top instanceof Element ? top.className : ""}`;
});
if (hudHit !== "ok") throw new Error(`легенда глотает HUD: ${hudHit}`);
await page.locator("details.legend summary").click();
await page.waitForTimeout(250);
const openBox = await page.locator("details.legend").boundingBox();
if (openBox === null || openBox.height > canvasBox.height * 0.45) throw new Error(`раскрытая легенда съедает канву: ${openBox?.height}px`);
const elided = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".legend-rows > span")];
  return rows.some((r) => r.scrollWidth > r.clientWidth);
});
if (!elided) throw new Error("длинный заголовок урока не резан — легенда распухнет без многоточия");
await shot("26-graph-375-legend.png");
await page.locator("details.legend summary").click();
ok("375: легенда свёрнута, ⤢ кликабелен, раскрытая — ≤45% канвы, заголовки резаны");

await page.locator("g.node").first().focus();
await page.keyboard.press("Enter");
await page.locator(".node-view h2").waitFor();
await rootClickable("после ⤢ fit, 375");
await shot("25-graph-375-node.png");
ok(`375: карта входит в центр (зум ${zoomValue}×), экран узла под картой`);
await page.setViewportSize({ width: 1280, height: 900 });
await page.reload();
await page.getByRole("button", { name: "Граф", exact: true }).click();
await page.getByRole("button", { name: "Граф", exact: true }).click();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByRole("button", { name: "К списку уроков" }).waitFor();

// The server dies: the refusal appears at the button the learner pressed,
// and the feed that was already on screen does not vanish.
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByRole("listitem").first().waitFor();
await app.close();

// The answer button answers for itself when the server is gone: the refusal
// stands next to it and the feed already on screen does not vanish.
const openCard = page.locator("article.check-card", { hasText: OPEN_STEM });
await openCard.locator('[role="radio"]').first().click();
await openCard.getByRole("button", { name: "Ответить" }).click();
await page.waitForTimeout(700);
const cardBody = await page.textContent("body");
if (!cardBody?.includes("сервер не отвечает")) throw new Error("отказ карточки не показался у кнопки");
await shot("08-card-offline-refusal.png");
ok("отказ сети показан у кнопки «Ответить», карточка на месте");

await page.fill("#say-field", "проверим отказ");
await page.getByRole("button", { name: "Сказать" }).click();
await page.waitForTimeout(700);
const body = await page.textContent("body");
if (!body?.includes("сервер не отвечает")) throw new Error("отказ не показался у кнопки");
if (!body?.includes("Теперь своими словами")) throw new Error("старая лента пропала при отказе");
await shot("04-server-down-stale.png");

// A lesson opened while the server is dead: the error is said out loud, not
// hidden behind an empty screen, and the retry stands next to it.
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Долгий разговор" }).click();
await page.getByRole("button", { name: "Повторить" }).first().waitFor();
// One announcement on the broken screen: the turn line and the feed fail on
// the same dead server, but only the feed — the place of the action — alerts.
const refusalAlerts = await page.locator('[role="alert"]').all();
if (refusalAlerts.length !== 1) {
  const where = await page.evaluate(() =>
    [...document.querySelectorAll('[role="alert"]')].map((el) => (el.closest("section,aside,form")?.className ?? el.parentElement?.className ?? "?") + ": " + (el.textContent ?? "").slice(0, 50)).join(" | "),
  );
  throw new Error(`уведомлений об отказе не одно (${refusalAlerts.length}): ${where}`);
}
ok("отказ объявлен ровно одним alert: строка хода уступает ленте");
await shot("05-feed-error.png");

await browser.close();
console.log("готово: пустой список, короткая лента, 520 записей, сервер лёг — отказ у кнопки, лента цела");

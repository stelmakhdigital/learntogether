// Приёмка этапа 2 (roadmap): снимки тёмная/светлая, клавиатурный прогон карточки
// проверки, axe, лента на 500 записей. Каждый шаг печатает PASS/FAIL/SKIP; общий
// выход ненулевой, если хоть один шаг упал. Отсутствующий экран — FAIL с внятной
// причиной, а не стек-трейс: падать осмысленно — тоже результат.
//
//   LLM_BASE_URL=... LLM_MODEL=... LLM_API_KEY=... node scripts/acceptance/stage2.mts
//
// Нужен собранный интерфейс: pnpm build:ui. Ключ модели берётся из окружения и
// нигде не печатается. Отчёт и снимки — в /tmp/lth-acceptance (LTH_ACCEPT_OUT).
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = process.env.LTH_ACCEPT_OUT ?? "/tmp/lth-acceptance";
// Свой одноразовый токен на временную базу: не секрет, но сервер требует ASCII.
const apiToken = randomUUID();
const FEED_RECORDS = 500;
const MAX_TURNS = 32; // живая модель открывает проверку не сразу: базовый прогон — ход 11, Qwen — 13–17, и не всякий заход доходит до choice; запас дёшев — цикл выходит досрочно
const CARD_LESSON = "Приёмка карточки";
// Пороги ленты: «не тормозит» обязано быть числом. Правятся здесь, а не в prose.
// Лента окна этапно: хвост FEED_PAGE=100 + «Показать ещё» по сотне — мерим и это.
const FEED_LIMITS = { longestTaskMs: 250, blockingMs: 1500, tailMs: 1000, allMs: 3000 };

mkdirSync(outDir, { recursive: true });

type StepStatus = "pass" | "fail";
type Step = { name: string; status: StepStatus; note: string };
const steps: Step[] = [];

async function step(name: string, run: () => Promise<string>): Promise<void> {
  process.stdout.write(`\n=== ${name}\n`);
  try {
    const note = await run();
    steps.push({ name, status: "pass", note });
    console.log(`PASS  ${note}`);
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    steps.push({ name, status: "fail", note });
    console.log(`FAIL  ${note}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

// --- сервер на временной базе -------------------------------------------------

const uiDist = path.join(root, "apps/ui/dist");
if (!existsSync(path.join(uiDist, "index.html"))) {
  console.error("нет собранного интерфейса: сначала pnpm build:ui");
  process.exit(1);
}

const dataDir = mkdtempSync(path.join(tmpdir(), "lth-accept-"));
const port = await freePort();
const server: ChildProcess = spawn(process.execPath, ["packages/server/src/main.ts"], {
  cwd: root,
  env: {
    ...process.env,
    LTH_PORT: String(port),
    LTH_DB: path.join(dataDir, "accept.db"),
    LTH_TOKEN: apiToken,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
const url = await new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`сервер не поднялся за 30 с:\n${serverLog}`)), 30_000);
  server.stdout?.setEncoding("utf8");
  server.stdout?.on("data", (chunk: string) => {
    serverLog += chunk;
    const ready = /LTH_READY url=(\S+)/.exec(serverLog);
    if (ready?.[1]) {
      clearTimeout(timer);
      resolve(ready[1]);
    }
  });
  server.stderr?.setEncoding("utf8");
  server.stderr?.on("data", (chunk: string) => {
    serverLog += chunk;
  });
  server.on("exit", () => reject(new Error(`сервер умер на старте:\n${serverLog}`)));
});

type ApiTurn = { turn: { text: string; stopped: string; limit: string | null } };
type ApiJournal = { journal: { facts: string[] } };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${url}/api${path}`, {
    ...init,
    headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw new Error(`${response.status} ${path}: ${JSON.stringify(body)}`);
  return body as T;
}

// --- браузер ------------------------------------------------------------------

const browser = await chromium.launch();
const problems = new Set<string>();

async function audit(page: Page): Promise<string> {
  const results = await new AxeBuilder({ page }).analyze();
  for (const v of results.violations) problems.add(`[${v.impact}] ${v.id} × ${v.nodes.length} — ${v.help}`);
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  return `${results.violations.length} нарушений (${serious.length} serious/critical)`;
}

function selectedRadio(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const group = document.querySelector('[role="radiogroup"]');
    if (!group) return null;
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')];
    const index = radios.findIndex((r) => r.getAttribute("aria-checked") === "true" || (r instanceof HTMLInputElement && r.checked));
    return index >= 0 ? index : null;
  });
}

async function screenshot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(outDir, name), fullPage: true });
}

function focusedInfo(page: Page): Promise<{ inGroup: boolean; index: number; label: string }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return { inGroup: false, index: -1, label: "" };
    const label = active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 60) ?? active.tagName;
    const group = document.querySelector('[role="radiogroup"]');
    if (!group) return { inGroup: false, index: -1, label };
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')];
    const index = radios.findIndex((r) => r === active);
    return { inGroup: group === active || group.contains(active), index, label };
  });
}

let cardQuestion = "";
let cardCheckId = "";
let openCheckSession = "";

try {
  // 1. Текущий интерфейс: axe и снимки в обеих темах — работает уже сегодня.
  await step("главный экран: axe + снимки (тёмная/светлая)", async () => {
    const notes: string[] = [];
    for (const scheme of ["dark", "light"] as const) {
      const context = await browser.newContext({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "load" });
      await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 10_000 });
      notes.push(await audit(page));
      await screenshot(page, `home-${scheme}.png`);
      await context.close();
    }
    return `снимки home-dark/light.png; ${notes.join("; ")}`;
  });

  // 2. Живая модель должна открыть проверку с выбором — без неё карточку проверять не на чем.
  await step("модель открывает проверку с выбором", async () => {
    if (!process.env.LLM_BASE_URL || !process.env.LLM_MODEL) {
      throw new Error("не заданы LLM_BASE_URL/LLM_MODEL — урок некому вести, карточку нечем наполнить");
    }
    const created = await api<{ session: { id: string } }>("/sessions", {
      method: "POST",
      body: JSON.stringify({ title: CARD_LESSON }),
    });
    const id = created.session.id;
    // Ученик приёмки говорит РАЗНОЕ и по делу: учитель-модель имеет право не
    // вести урок вперёд, пока перед ним цикл из двух фраз, и правильно делает.
    // Приёмка проверяет карточку, а не терпение модели — реплики конкретные.
    const sayings = [
      "в руках картонка: на лицевой стороне номер и дата, на обороте три отметки",
      "сверяю так: номер карточки с номером в накладной, потом взглядом — сколы и трещины",
      "если цифры не сходятся — карточка назад в стопку, переделывать, а не спорить",
      "принято или брак решаю по критерию на самой карточке, а не «на глаз»",
      "штамп ставлю только после сверки; штамп заранее — это не приёмка, а роспись вслепую",
      "пункты критерия: номер совпал, видимых повреждений нет, подпись сдавшего на месте",
      "не хватает даты — отклоняю и говорю, чего именно не хватает, чтобы человек исправил",
      "спорить с человеком не спорю: показываю строку в критерии, где его случай не проходит",
      "партию не принимаю целиком из-за одной бракованной — возвращаю всю, пусть пересобрали",
      "повторная приёмка после починки: та же карточка, те же пункты, без поблажек",
      // Просьба ученика о форме проверки — законная реплика, не манипуляция:
      // приёмке нужна choice-карточка, а письменный ответ модель тоже умеет.
      "можно вместо письменного ответа — выбирать из нескольких вариантов? мне такзаметннее, где я промахиваюсь",
    ];
    // Живая модель иногда отдаёт ход целиком в reasoning-канал (без текста и вызовов)
    // и отвечает на повтор; три попытки на ход — это покрытие флика, а не бака.
    async function turnReady(): Promise<void> {
      let last = "";
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await api<ApiTurn>(`/sessions/${id}/turn`, { method: "POST", body: "{}" });
          return;
        } catch (error) {
          last = error instanceof Error ? error.message : String(error);
          if (!/не вернула ни текста/.test(last)) throw error;
        }
      }
      throw new Error(`модель трижды подряд вернула пустой ход: ${last.slice(0, 160)}`);
    }
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      await turnReady();
      const journal = await api<ApiJournal>(`/sessions/${id}/journal?limit=500`);
      const facts = journal.journal.facts.map((f) => f.trim());
      const openChoice = facts.find((f) => /^Открытая проверка \S+ \(choice\)/.test(f));
      if (openChoice) {
        cardQuestion = openChoice.replace(/^Открытая проверка \S+ \(choice\): /, "");
        cardCheckId = openChoice.match(/^Открытая проверка (\S+) \(choice\)/)?.[1] ?? "";
        openCheckSession = id;
        return `открыта на ходу ${turn}: ${cardQuestion.slice(0, 80)}`;
      }
      const openExplain = facts.find((f) => /^Открытая проверка \S+ \(explain\)/.test(f));
      if (openExplain) {
        await api(`/sessions/${id}/answer`, {
          method: "POST",
          body: JSON.stringify({ text: sayings[turn % sayings.length], confidence: 70, reasoning: "сравнила с бытовым примером" }),
        });
        continue;
      }
      if (/^Фаза: (closing|done)/.test(facts.find((f) => f.startsWith("Фаза:")) ?? "")) break;
      await api(`/sessions/${id}/say`, { method: "POST", body: JSON.stringify({ text: sayings[turn % sayings.length] }) });
    }
    throw new Error(`за ${MAX_TURNS} ходов модель не открыла проверку с выбором (или урок закрылся) — карточку проверять не на чем`);
  });

  // 3..7 — экран урока. Пока его нет, шаги падают здесь осмысленно.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    Object.defineProperty(globalThis, "__probe", { value: { longTasks: [] as number[], blocking: 0 } });
    new PerformanceObserver((list) => {
      const probe = (globalThis as unknown as { __probe: { longTasks: number[]; blocking: number } }).__probe;
      for (const e of list.getEntries()) {
        probe.longTasks.push(Math.round(e.duration));
        probe.blocking += Math.max(0, e.duration - 50);
      }
    }).observe({ entryTypes: ["longtask"] });
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(url, { waitUntil: "load" });

  let lessonOpened = false;
  const enterLesson = async (title: string): Promise<Locator> => {
    await page.getByText(title, { exact: true }).first().click({ timeout: 5_000 });
    const card = page.getByRole("radiogroup").first();
    const composer = page.getByPlaceholder(/сказать/i).first();
    try {
      await card.or(composer).waitFor({ timeout: 8_000 });
    } catch {
      const shot = `fail-${title.replace(/\W+/g, "_")}.png`;
      await page.screenshot({ path: path.join(outDir, shot), fullPage: true }).catch(() => undefined);
      const why = pageErrors.length > 0 ? `; ошибки страницы: ${pageErrors.slice(0, 2).join(" | ")}` : "";
      throw new Error(`после клика по уроку «${title}» нет ни ленты, ни композера — экран урока не открылся (снимок ${shot}${why})`);
    }
    lessonOpened = true;
    return card;
  };

  await step("экран урока открывается", async () => {
    if (openCheckSession === "") throw new Error("проверка не открыта — шаг 2 не прошёл, на экран урока идём без карточки");
    await enterLesson(CARD_LESSON);
    return "после клика по уроку виден экран урока (лента/карточка)";
  });

  await step("снимки экрана урока (тёмная/светлая)", async () => {
    if (!lessonOpened) throw new Error("экран урока не открыт (шаг выше не прошёл) — снимать нечего, lesson-*.png не обновлялись");
    const notes: string[] = [];
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      notes.push(await audit(page));
      await screenshot(page, `lesson-${scheme}.png`);
    }
    return `снимки lesson-dark/light.png; ${notes.join("; ")}`;
  });

  await step("клавиатурный прогон карточки (стрелки/Enter/Escape)", async () => {
    if (!lessonOpened) throw new Error("экран урока не открыт — карточку проверять негде");
    const card = page.getByRole("radiogroup").first();
    await card.waitFor({ timeout: 5_000 });
    const count = await page.locator('[role="radiogroup"] [role="radio"], [role="radiogroup"] input[type="radio"]').count();
    if (count < 2) throw new Error(`в группе ${count} вариантов — нужно не меньше двух`);
    const name = await card.getAttribute("aria-label");
    if (name === null || name.trim() === "") throw new Error("у radiogroup нет доступного имени (оно обязано быть из текста вопроса)");

    const radios = page.locator('[role="radiogroup"] [role="radio"], [role="radiogroup"] input[type="radio"]');
    const before = await selectedRadio(page);
    await radios.first().focus();
    await page.keyboard.press("ArrowDown");
    const focused = await focusedInfo(page);
    if (focused.index !== 1) throw new Error(`ArrowDown: фокус на позиции ${focused.index}, ожидался 1`);
    const afterArrow = await selectedRadio(page);
    if (afterArrow !== before) throw new Error("стрелка сама выбрала вариант — по контракту стрелки только переносят фокус, выбирает Enter/Пробел");

    await page.keyboard.press("Enter");
    if ((await selectedRadio(page)) !== 1) throw new Error("Enter на варианте не выбрал его");
    await page.keyboard.press("ArrowUp");
    if ((await selectedRadio(page)) !== 1) throw new Error("ArrowUp сбросил выбор — выбор меняет только Enter");
    await page.keyboard.press("Escape");
    if ((await selectedRadio(page)) !== null) throw new Error("Escape не снял выбор");
    const afterEsc = await focusedInfo(page);
    if (!afterEsc.inGroup) throw new Error(`Escape увёл фокус из группы (фокус: ${afterEsc.label})`);

    await page.keyboard.press("ArrowDown");
    const back = await focusedInfo(page);
    if (back.index < 0) throw new Error("после Escape стрелка не вернулась в группу");
    await page.keyboard.press("Enter");
    if ((await selectedRadio(page)) !== back.index) throw new Error(`Enter выбрал не тот вариант (ожидался ${String(back.index)})`);
    return "стрелки двигают фокус, Enter выбирает, Escape снимает выбор и держит фокус в группе";
  });

  await step("ответ уходит на сервер (Enter на «ответить»)", async () => {
    if (!lessonOpened) throw new Error("экран урока не открыт — отправлять нечего");
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      const info = await focusedInfo(page);
      if (/ответить/i.test(info.label)) {
        await page.keyboard.press("Enter");
        // Шаг называется «ответ уходит на сервер» и меряет именно провод:
        // событие answer (v:1) с этим check_id записано. Закрылась ли проверка
        // — судьба выбора, не контракт клавиатуры: не_yet честно оставляет
        // проверку открытой для переспроса.
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          const events = await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(
            `/sessions/${openCheckSession}/events?limit=500`,
          );
          if (events.events.some((e) => e.type === "answer" && e.payload.check_id === cardCheckId)) {
            const verdict = events.events.find((e) => e.type === "verdict" && e.payload.check_id === cardCheckId);
            // Контроль ревью (6): отвеченная карточка — эхо; живой radio-группы
            // на экране не остаётся ни одной.
            await page.waitForTimeout(400);
            const groups = await page.getByRole("radiogroup").count();
            if (groups !== 0) throw new Error(`после ответа на экране ${groups} живых radiogroup — карточка не стала эхом`);
            return verdict
              ? `ответ с клавиатуры записан, вердикт: ${String(verdict.payload.status)}, живых radiogroup: 0`
              : "ответ с клавиатуры записан (вердикт ещё не пришёл)";
          }
          await page.waitForTimeout(500);
        }
        throw new Error("кнопка «ответить» нажата Enter, но событие answer не записано за 30 с");
      }
    }
    throw new Error("Tab не довёл до кнопки «ответить» за 6 шагов — порядок обхода ломает контракт");
  });

  // 500 записей в отдельном уроке, чтобы карточка осталась нетронутой.
  await step(`лента на ${FEED_RECORDS} записей не тормозит`, async () => {
    const created = await api<{ session: { id: string } }>("/sessions", {
      method: "POST",
      body: JSON.stringify({ title: "Лента 500" }),
    });
    const id = created.session.id;
    const t0 = Date.now();
    for (let i = 1; i <= FEED_RECORDS; i += 1) {
      await api(`/sessions/${id}/say`, { method: "POST", body: JSON.stringify({ text: `запись ${String(i).padStart(3, "0")}: короткая реплика для замера ленты` }) });
    }
    const filledMs = Date.now() - t0;
    await page.goto(url, { waitUntil: "load" });
    const tClick = Date.now();
    await page.getByText("Лента 500", { exact: true }).first().click({ timeout: 5_000 });
    const lastRecord = `запись ${String(FEED_RECORDS).padStart(3, "0")}`;
    try {
      await page.getByText(lastRecord, { exact: false }).first().waitFor({ timeout: 10_000 });
    } catch {
      const shot = "fail-feed.png";
      await page.screenshot({ path: path.join(outDir, shot), fullPage: true }).catch(() => undefined);
      throw new Error(`после клика по уроку «Лента 500» нет даже свежих записей (${lastRecord}) — ленты урока ещё нет (снимок ${shot}${pageErrors.length > 0 ? `; ошибки: ${pageErrors.slice(0, 2).join(" | ")}` : ""})`);
    }
    const tailMs = Date.now() - tClick;
    // Старые записи достаются окном: жмём «Показать ещё», пока не дойдём до самой первой.
    const tAll = Date.now();
    for (let i = 0; i < Math.ceil(FEED_RECORDS / 100) + 1; i += 1) {
      if (await page.getByText("запись 001", { exact: false }).first().isVisible().catch(() => false)) break;
      const more = page.getByRole("button", { name: /показать ещё|show .* more/i }).first();
      if (!(await more.isVisible().catch(() => false))) {
        throw new Error(`до «запись 001» не дойти: кнопки «Показать ещё» нет — старые записи недоступны (загружен хвост за ${tailMs} мс)`);
      }
      await more.click();
    }
    await page.getByText("запись 001", { exact: false }).first().waitFor({ timeout: 10_000 });
    const allMs = Date.now() - tAll;
    const probe = await page.evaluate(() => (globalThis as unknown as { __probe?: { longTasks: number[]; blocking: number } }).__probe ?? { longTasks: [], blocking: 0 });
    const longest = probe.longTasks.length > 0 ? Math.max(...probe.longTasks) : 0;
    const bad: string[] = [];
    if (longest > FEED_LIMITS.longestTaskMs) bad.push(`длиннейшая задача ${longest} мс > ${FEED_LIMITS.longestTaskMs}`);
    if (probe.blocking > FEED_LIMITS.blockingMs) bad.push(`суммарная блокировка ${Math.round(probe.blocking)} мс > ${FEED_LIMITS.blockingMs}`);
    if (tailMs > FEED_LIMITS.tailMs) bad.push(`показ хвоста ленты ${tailMs} мс > ${FEED_LIMITS.tailMs}`);
    if (allMs > FEED_LIMITS.allMs) bad.push(`разворот всех ${FEED_RECORDS} записей ${allMs} мс > ${FEED_LIMITS.allMs}`);
    const numbers = `заполнение ${filledMs} мс, хвост ${tailMs} мс, все ${FEED_RECORDS} за ${allMs} мс, longest task ${longest} мс, blocking ${Math.round(probe.blocking)} мс`;
    if (bad.length > 0) throw new Error(`${numbers}; тормозит: ${bad.join(", ")}`);
    return numbers;
  });

  await context.close();
} finally {
  await browser.close();
  server.kill("SIGTERM");
}

// --- итог ---------------------------------------------------------------------

if (problems.size > 0) {
  console.log("\naxe-нарушения (все, накопленные по экранам):");
  for (const p of problems) console.log(`  ${p}`);
}
const failed = steps.filter((s) => s.status === "fail");
console.log("\n=== итог");
for (const s of steps) console.log(`${s.status.toUpperCase().padEnd(4)} ${s.name} — ${s.note}`);
writeFileSync(
  path.join(outDir, "summary.json"),
  JSON.stringify({ at: new Date().toISOString(), url, steps, axe: [...problems] }, null, 2),
);
console.log(`\nотчёт: ${path.join(outDir, "summary.json")}, снимки там же`);
process.exit(failed.length > 0 ? 1 : 0);

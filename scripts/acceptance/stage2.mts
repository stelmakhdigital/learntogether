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
import fs, { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

// Живая модель иногда отдаёт ход целиком в reasoning-канал (без текста и вызовов)
// и отвечает на повтор; три попытки на ход — это покрытие флика, а не бака.
async function turnWithRetry(sessionId: string): Promise<void> {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await api<ApiTurn>(`/sessions/${sessionId}/turn`, { method: "POST", body: "{}" });
      return;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (!/не вернула ни текста|нет ответа за/.test(last)) throw error; // эндпоинт под чужой нагрузкой то молчит, то молчит в reasoning — ретраим и то, и то
    }
  }
  throw new Error(`модель трижды подряд вернула пустой ход: ${last.slice(0, 160)}`);
}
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
// Деталь оценщика (колонка verdict.detail) — серверная, на провод не ездит.
// Читается из базы прямо здесь, пока сервер её держит: приёмка сверяет,
// что деталь непустая, в события не попала, и учитель назвал её вслух своими словами.
const dbFile = path.join(dataDir, "accept.db");
const dataPkg = await import(new URL("../../packages/data/src/index.ts", import.meta.url));
const gaps: { sessionId: string; checkId: string; status: string; code: string; items: number; echoes: number; detail: string | null }[] = [];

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
      // Форму проверки просит сам ученик — законная реплика. Сначала письменная:
      // только на ней включается оценщик и рождается деталь вердикта (шаг detail-column).
      "я лучше объясню словами, чем выберу вариант — дай мне проверку с письменным ответом",
      "если цифры не сходятся — карточка назад в стопку, переделывать, а не спорить",
      "принято или брак решаю по критерию на самой карточке, а не «на глаз»",
      "штамп ставлю только после сверки; штамп заранее — это не приёмка, а роспись вслепую",
      "пункты критерия: номер совпал, видимых повреждений нет, подпись сдавшего на месте",
      "не хватает даты — отклоняю и говорю, чего именно не хватает, чтобы человек исправил",
      "спорить с человеком не спорю: показываю строку в критерии, где его случай не проходит",
      "партию не принимаю целиком из-за одной бракованной — возвращаю всю, пусть пересобрали",
      "повторная приёмка после починки: та же карточка, те же пункты, без поблажек",
      // А теперь вторая форма — приёмке нужна и choice-карточка для клавиатурного прогона.
      "а теперь можно выбрать из нескольких вариантов? мне так заметнее, где я промахиваюсь",
    ];
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      await turnWithRetry(id);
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
        const explainId = openExplain.match(/^Открытая проверка (\S+) \(explain\)/)?.[1] ?? "";
        // Ответ заведомо неполный: приёмке нужен not_yet с деталью, а не случайный проход.
        await api(`/sessions/${id}/answer`, {
          method: "POST",
          body: JSON.stringify({ text: "что-то про сверку номеров и брак, но точные пункты не упомню", confidence: 40, reasoning: "помню общо, детали путаю" }),
        });
        // Ловим вердикт оценщика и его деталь — она кормит шаг про detail-column.
        // Сбой захвата не должен ломать шаг 2: карточку с выбором мы ещё не увидели.
        try {
          const verdictDeadline = Date.now() + 90_000;
          while (Date.now() < verdictDeadline) {
            const events = await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(
              `/sessions/${id}/events?limit=500`,
            );
            const verdict = events.events.find(
              (e) => e.type === "verdict" && String(e.payload.check_id ?? "") === explainId,
            );
            if (verdict) {
              const db = dataPkg.openDb(dbFile);
              try {
                gaps.push({
                  sessionId: id,
                  checkId: explainId,
                  status: String(verdict.payload.status ?? ""),
                  code: String(verdict.payload.reason_code ?? verdict.payload.reason ?? ""),
                  items: Number(verdict.payload.items ?? 0),
                  echoes: Number(verdict.payload.echoes ?? 0),
                  detail: dataPkg.verdictDetail(db, explainId) as string | null,
                });
              } finally {
                db.close();
              }
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        } catch {
          /* деталь не вычитана — шаг про detail-column сам скажет, что её нечем проверить */
        }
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
  const turnStatuses: number[] = [];
  page.on("response", (response) => {
    if (/\/api\/sessions\/[^/]+\/turn/.test(response.url())) turnStatuses.push(response.status());
  });
  await page.goto(url, { waitUntil: "load" });

  let lessonOpened = false;
  const enterLesson = async (title: string): Promise<Locator> => {
    await page.getByText(title, { exact: true }).first().click({ timeout: 5_000 });
    const card = page.getByRole("radiogroup").first();
    const composer = page.getByPlaceholder(/сказать/i).first();
    try {
      // Первый кадр полного урока с Prose-лентой рисуется дольше короткой таймы —
      // 8 с ловили рендер не всегда, ждём 25.
      await card.or(composer).waitFor({ timeout: 25_000 });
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
    await page.waitForTimeout(150); // фокус переезжает после re-render — даём кадр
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
            if (!verdict) return "ответ с клавиатуры записан (вердикт ещё не пришёл)";
            // Вердикт объявляется один раз: в карточке ровно один role=status,
            // и в нём слова вердикта — «ждёт вердикта…» к этому моменту снят.
            const expected = String(verdict.payload.status) === "passed" ? "верно" : "пока не так";
            const live = await page.evaluate(([checkId, word]) => {
              const card = document.querySelector(`article.check-card:has(#stem-${checkId})`);
              if (!card) return "карточки на экране нет";
              const statuses = [...card.querySelectorAll('[role="status"]')];
              if (statuses.length !== 1) return `живых статусов в карточке: ${statuses.length}`;
              const text = (statuses[0]?.textContent ?? "").replace(/\s+/g, " ").trim();
              if (!text.includes(word)) return `статус не про вердикт: ${text}`;
              if (text.includes("ждёт вердикта")) return "pending и вердикт читаются вместе";
              return "ok";
            }, [cardCheckId, expected] as const);
            if (live !== "ok") throw new Error(`вердикт объявлен неверно: ${live}`);
            return `ответ с клавиатуры записан, вердикт: ${String(verdict.payload.status)} объявлен одним статусом, живых radiogroup: 0`;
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

  // --- SSE: ход дорастает, стоп прерывает, отказ повторяем ----------------------

  async function startTurn(text: string): Promise<void> {
    const field = page.getByPlaceholder(/сказать/i);
    await field.fill(text);
    await page.getByRole("button", { name: /^сказать$/i }).click();
  }

  const turnEnd = async (): Promise<void> => {
    await page.getByRole("status").filter({ hasText: /говорит/i }).waitFor({ state: "hidden", timeout: 120_000 });
  };

  // Сиротский ход отравляет все последующие шаги: любой шаг с ходом обязан
  // оставить сервер свободным, даже когда утверждение упало посреди стрима.
  async function ensureQuiet(): Promise<void> {
    const st = page.getByRole("status").filter({ hasText: /говорит/i });
    if (await st.isVisible().catch(() => false)) {
      const stop = page.getByRole("button", { name: /^стоп$/i });
      if (await stop.isVisible().catch(() => false)) await stop.click().catch(() => undefined);
      await st.waitFor({ state: "hidden", timeout: 30_000 }).catch(() => undefined);
      await page.waitForTimeout(1000); // замок снимается на финализации
    }
  }

  // --- Шаг B2 (design/b2-feed): якорь прокрутки — лента не прыгает. ----------
  await step("лента не прыгает: «Показать ещё» и рефетч держат видимую запись на месте", async () => {
    await page.goto(url, { waitUntil: "load" });
    await page.getByText("Лента 500", { exact: true }).first().click({ timeout: 5_000 });
    await page.getByText("запись 500", { exact: false }).first().waitFor({ timeout: 10_000 });

    // Позиция записи на экране — то, что уезжает без якоря.
    // Узел-хендел: мерим один и тот же DOM-узел, а не его текст — дубликаты
    // реплик и срез по 30 знакам не путают запись.
    const mark = (which: "first" | "last") =>
      page.evaluate((pick: string) => {
        let found: { top: number } | null = null;
        document.querySelectorAll("[data-lth-jump]").forEach((old) => old.removeAttribute("data-lth-jump"));
        let chosen: Element | null = null;
        for (const el of document.querySelectorAll(".feed > li")) {
          const rect = el.getBoundingClientRect();
          if (rect.bottom <= 0) continue;
          if (rect.top >= window.innerHeight) break;
          if (chosen === null || pick === "last") {
            chosen = el;
            found = { top: Math.round(rect.top) };
          }
          if (pick === "first") break;
        }
        // Атрибут — ровно на одном узле: иначе querySelector мерит не тот ряд.
        if (chosen !== null) chosen.setAttribute("data-lth-jump", "1");
        return found;
      }, which);
    const topOf = () =>
      page.evaluate(() => {
        const el = document.querySelector("[data-lth-jump]");
        return el === null ? null : Math.round(el.getBoundingClientRect().top);
      });

    // «Показать ещё»: сто старых записей вставляется НАД экраном.
    const first = await mark("first");
    if (first === null) throw new Error("на экране нет ни одной записи ленты — мерить нечего");
    await page.getByRole("button", { name: /показать ещё/i }).first().click();
    await page.waitForFunction(() => document.querySelectorAll(".feed > li").length >= 200, null, { timeout: 5_000 });
    const movedMore = await topOf();
    const shiftMore = movedMore === null ? Number.NaN : movedMore - first.top;
    const jumpMore = Math.abs(shiftMore);

    // Рефетч: новая запись сдвигает окно вперёд, голова окна уходит наверх.
    // Мерим на уроке из 150 записей: окно в 100 здесь скользит, а серверная
    // страница в 500 (`FEED_MAX`) причастна не была — иначе записи за 500 не
    // дошли бы до экрана по другой причине.
    const seeded = await api<{ session: { id: string } }>("/sessions", { method: "POST", body: JSON.stringify({ title: "Лента-якорь" }) });
    for (let i = 1; i <= 150; i += 1) {
      await api(`/sessions/${seeded.session.id}/say`, { method: "POST", body: JSON.stringify({ text: `страница ${String(i).padStart(3, "0")}: короткая реплика для замера якоря` }) });
    }
    await page.goto(url, { waitUntil: "load" });
    await page.getByText("Лента-якорь", { exact: true }).first().click({ timeout: 5_000 });
    await page.getByText("страница 150", { exact: false }).first().waitFor({ timeout: 10_000 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await mark("last");
    if (last === null) throw new Error("у конца ленты нет записи — мерить нечего");
    await startTurn("якорь: рефетч не должен двигать ленту");
    await page.getByText("якорь: рефетч не должен двигать ленту", { exact: false }).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(400);
    const movedRefetch = await topOf();
    const shiftRefetch = movedRefetch === null ? Number.NaN : movedRefetch - last.top;
    const jumpRefetch = Math.abs(shiftRefetch);
    await ensureQuiet();

    const bad: string[] = [];
    if (!(jumpMore <= 1)) bad.push(`после «Показать ещё» помеченная запись уехала на ${String(shiftMore)} px`);
    if (!(jumpRefetch <= 1)) bad.push(`после рефетча помеченная запись уехала на ${String(shiftRefetch)} px`);
    if (bad.length > 0) {
      // Кадр и числа остаются и при падении: симtom смотрят, а не пересказывают.
      const shot = "fail-jump.png";
      await page.screenshot({ path: path.join(outDir, shot), fullPage: false }).catch(() => undefined);
      throw new Error(`${bad.join("; ")} (снимок ${shot})`);
    }
    return `сдвиг видимой записи: «Показать ещё» ${String(shiftMore)} px, рефетч ${String(shiftRefetch)} px (норма |Δ|≤1)`;
  });

  await step("ход по SSE: текст учителя дорастает", async () => {
    try {
    // После шага про ленту страница осталась на уроке «Лента 500» — возвращаемся к карточному.
    await page.goto(url, { waitUntil: "load" });
    await enterLesson(CARD_LESSON);
    if (!process.env.LLM_BASE_URL || !process.env.LLM_MODEL) throw new Error("не заданы LLM_* — хода не будет");
    await startTurn("Объясни, пожалуйста, чуть подробнее, где в быту видно неубывание энтропии. Два абзаца.");
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ timeout: 20_000 });
    const live = page.locator(".live-text");
    await live.waitFor({ timeout: 90_000 });
    // Один присланный кусок — это не стрим: ловим не меньше двух приростов подряд.
    let last = (await live.textContent())?.length ?? 0;
    let growths = 0;
    for (let i = 0; i < 60 && growths < 2; i += 1) {
      await page.waitForTimeout(400);
      const len = (await live.textContent({ timeout: 2_000 }).catch(() => null))?.length ?? last;
      if (len > last) {
        growths += 1;
        last = len;
      }
      if (!(await status.isVisible().catch(() => false))) break;
    }
    await turnEnd();
    if (growths < 2) throw new Error(`текст учителя дорос всего ${String(growths)} раз(а) до конца хода — SSE не виден, ответ пришёл куском`);
    await page.screenshot({ path: path.join(outDir, "stream-text.png"), fullPage: false });
    return `живой текст рос ${String(growths)}+ раз, итоговая длина ${String(last)} знаков`;
    } finally {
      await ensureQuiet();
    }
  });

  await step("стоп прерывает ход, в ленте видно событие остановки", async () => {
    try {
    await startTurn("Теперь большой вопрос: разбери подробно, почему само обратное не собирается. Три абзаца.");
    const stop = page.getByRole("button", { name: /^стоп$/i });
    await stop.waitFor({ timeout: 20_000 });
    await stop.click();
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ state: "hidden", timeout: 15_000 });
    const note = page.getByText(/ход остановлен/i).first();
    try {
      await note.waitFor({ timeout: 10_000 });
    } catch {
      const shot = "fail-stop.png";
      await page.screenshot({ path: path.join(outDir, shot), fullPage: true }).catch(() => undefined);
      throw new Error(`стоп нажат, но события «ход остановлен» в ленте нет за 10 с (снимок ${shot}${pageErrors.length > 0 ? `; ошибки: ${pageErrors.slice(0, 2).join(" | ")}` : ""})`);
    }
    await page.screenshot({ path: path.join(outDir, "stop-event.png"), fullPage: false });
    return "кнопка «стоп» прервала ход, «ход остановлен» видно в ленте";
    } finally {
      await ensureQuiet();
    }
  });

  await step("отказ у кнопки, «повторить ход» повторяет запрос", async () => {
    // Второй сервер с заведомо мёртвым эндпоинтом: отказ настолько честный, насколько воспроизводимый.
    const deadPort = await freePort();
    const deadDb = path.join(mkdtempSync(path.join(tmpdir(), "lth-dead-")), "dead.db");
    const dead: ChildProcess = spawn(process.execPath, ["packages/server/src/main.ts"], {
      cwd: root,
      env: {
        ...process.env,
        LTH_PORT: String(deadPort),
        LTH_DB: deadDb,
        LTH_TOKEN: apiToken,
        LLM_BASE_URL: "http://127.0.0.1:9/v1",
        LLM_MODEL: "отказной-стенд",
        LLM_API_KEY: "dead-endpoint-key",
      },
      stdio: ["ignore", "pipe", "pipe"],
    // Логи сервера — в отчёт: когда он падает посреди прогона, причину надо
    // видеть в логах, а не гадать по ERR_CONNECTION_REFUSED.
    ...(process.env.LTH_SERVER_LOG ? { stderr: fs.createWriteStream(process.env.LTH_SERVER_LOG, { flags: "a" }) } : {}),
    });
    let deadLog = "";
    const deadUrl = await new Promise<string>((resolve, reject) => {
      dead.stdout?.setEncoding("utf8");
      dead.stderr?.setEncoding("utf8");
      const onData = (chunk: string): void => {
        deadLog += chunk;
        const ready = /LTH_READY url=(\S+)/.exec(deadLog);
        if (ready?.[1]) resolve(ready[1]);
      };
      dead.stdout?.on("data", onData);
      dead.stderr?.on("data", onData);
      setTimeout(() => reject(new Error(`отказной сервер не поднялся:\n${deadLog}`)), 20_000);
    });
    try {
      const created = await fetch(`${deadUrl}/api/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Отказной стенд" }),
      }).then((r) => r.json() as Promise<{ session?: { id: string } }>);
      if (!created.session) throw new Error(`отказной сервер не создал урок: ${JSON.stringify(created)}`);
      const deadPage = await context.newPage();
      await deadPage.goto(deadUrl, { waitUntil: "load" });
      await deadPage.getByText("Отказной стенд", { exact: true }).first().click({ timeout: 5_000 });
      await deadPage.getByPlaceholder(/сказать/i).fill("Скажи что-нибудь");
      await deadPage.getByRole("button", { name: /^сказать$/i }).click();
      const retry = deadPage.getByRole("button", { name: /повторить ход/i });
      try {
        await retry.waitFor({ timeout: 30_000 });
      } catch {
        const shot = "fail-refusal.png";
        await deadPage.screenshot({ path: path.join(outDir, shot), fullPage: true }).catch(() => undefined);
        throw new Error(`при недоступной модели нет «повторить ход» у кнопки (снимок ${shot})`);
      }
      await deadPage.screenshot({ path: path.join(outDir, "refusal-retry.png"), fullPage: false });
      // Повтор = новый запрос: ошибка гаснет на время хода и возвращается снова.
      await retry.click();
      const alert = deadPage.getByRole("alert").filter({ hasText: /не ответил|не отвечает|connect|ECONN/i });
      await alert.waitFor({ state: "hidden", timeout: 10_000 });
      await alert.waitFor({ state: "visible", timeout: 30_000 });
      return "отказ показан у кнопки, клик «повторить ход» переотправил ход и получил отказ снова";
    } finally {
      dead.kill("SIGTERM");
    }
  });

  await step("submit одна: фокус живёт через Сказать→стоп→Сказать", async () => {
    try {
    await page.goto(url, { waitUntil: "load" });
    await enterLesson(CARD_LESSON);
    await page.getByPlaceholder(/сказать/i).fill("Одно предложение: чем измеряется энтропия?");
    await page.keyboard.press("Tab");
    const s1 = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      el.dataset.probe = "submit";
      return { name: el.textContent?.trim() ?? "", disabled: el.hasAttribute("disabled") };
    });
    if (s1 === null || !/сказать/i.test(s1.name) || s1.disabled) throw new Error(`Tab не встал на активную «Сказать»: ${JSON.stringify(s1)}`);
    await page.keyboard.press("Enter");
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ timeout: 20_000 });
    const s2 = await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLElement
        ? { same: el.dataset.probe === "submit", name: (el.textContent?.trim() ?? "").slice(0, 60), tag: el.tagName }
        : null;
    });
    if (s2?.same !== true) throw new Error(`на переходе Сказать→стоп фокус пропал (submit перестал быть тем же элементом): ${JSON.stringify(s2)}`);
    await page.keyboard.press("Enter"); // тот же узел теперь «стоп»
    await status.waitFor({ state: "hidden", timeout: 20_000 });
    const s3 = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return { same: false, where: "ничего" };
      return { same: el.dataset.probe === "submit", where: `${el.tagName} ${(el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.placeholder ?? "").slice(0, 30)}`.trim() };
    });
    if (s3?.same !== true && /BODY|html/i.test(s3?.where ?? "BODY")) {
      throw new Error(`после «стоп» фокус упал в никуда (${s3?.where}) — кнопка стала disabled вместе с пустым полем, экранному диктору негде продолжить`);
    }
    return `Сказать→стоп: фокус на том же узле (${s2.name}); после стопа: ${s3?.same === true ? "тот же узел" : s3?.where}`;
    } finally {
      await ensureQuiet();
    }
  });

  await step("дельты скрыты от скринридера, статус один, готовая реплика приходит лентой", async () => {
    try {
    await startTurn("Объясни двумя абзацами, почему разлитое тепло само не собирается обратно.");
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ timeout: 20_000 });
    const statusCount = await page.getByRole("status").filter({ hasText: /говорит/i }).count();
    const live = page.locator(".live-text");
    await live.waitFor({ timeout: 90_000 });
    const spoken = (await live.textContent())?.replace(/\s+/g, " ").trim().slice(0, 40) ?? "";
    if ((await live.getAttribute("aria-hidden")) !== "true") throw new Error("растущий текст не скрыт от скринридера (aria-hidden != true)");
    const inside = await page.evaluate((t) => {
      const st = document.querySelector('[role="status"]');
      return st !== null && (st.textContent ?? "").replace(/\s+/g, " ").includes(t.slice(0, 20));
    }, spoken);
    if (inside) throw new Error("дельты сидят внутри role=status — скринридер перечитает их все");
    await page.getByRole("button", { name: /^стоп$/i }).click();
    await status.waitFor({ state: "hidden", timeout: 15_000 });
    // Лента перезапрашивает события через ~500 мс после стопа — ждём строку, а не гадаем.
    let inFeed = false;
    for (let i = 0; i < 15 && !inFeed; i += 1) {
      inFeed = await page.getByText(spoken.slice(0, 30), { exact: false }).first().isVisible().catch(() => false);
      if (!inFeed) await page.waitForTimeout(500);
    }
    if (!inFeed) throw new Error(`дошедшая реплика (${spoken.slice(0, 40)}…) не появилась строкой ленты — скринридер её не прочитает`);
    if (statusCount !== 1) throw new Error(`элементов role=status с «говорит»: ${String(statusCount)}`);
    return "дельты aria-hidden, статус «учитель говорит…» один, реплика дошла в ленту как обычная строка";
    } finally {
      await ensureQuiet();
    }
  });

  await step("двойной клик по «сказать» не заводит второй ход", async () => {
    try {
    const { sessions } = await api<{ sessions: { id: string; title: string }[] }>("/sessions");
    const lessonId = sessions.find((s) => s.title === CARD_LESSON)?.id ?? "";
    if (lessonId === "") throw new Error(`урок «${CARD_LESSON}» не найден в списке — считать ходы негде`);
    const before = await api<{ events: { type: string }[] }>(`/sessions/${lessonId}/events?limit=500`);
    const closedBefore = before.events.filter((e) => e.type === "teacher_text" || e.type === "turn_stopped").length;
    await page.getByPlaceholder(/сказать/i).fill("Коротко: одно измерение энтропии своими словами.");
    // Синхронно два клика из JS — второй ловит кнопку до ре-рендера, когда disabled ещё не проставлен.
    const clicked = await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => /^сказать$/i.test(b.textContent?.trim() ?? ""));
      if (!btn) return 0;
      btn.click();
      btn.click();
      return 2;
    });
    if (clicked !== 2) throw new Error("кнопка «сказать» не найдена для двойного клика");
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ timeout: 20_000 });
    const blockedByLock = turnStatuses.filter((s) => s === 409).length;
    await page.getByRole("button", { name: /^стоп$/i }).click();
    await status.waitFor({ state: "hidden", timeout: 15_000 });
    await page.waitForTimeout(3000);
    const statusAgain = await status.isVisible().catch(() => false);
    if (statusAgain) throw new Error("после стопа ход ожил второй раз — двойной клик завёл второй стрим");
    await page.waitForTimeout(8000); // события после стопа оседают: и свой, и сиротский ход
    const after = await api<{ events: { type: string }[] }>(`/sessions/${lessonId}/events?limit=500`);
    const closed = (rows: { type: string }[]) => rows.filter((e) => e.type === "teacher_text" || e.type === "turn_stopped").length;
    const says = (rows: { type?: string; payload?: string }[]) => rows.filter((e) => e.type === "say").length;
    const closedDelta = closed(after.events) - closedBefore;
    const sayDelta = says(after.events as { type: string }[]) - says(before.events as { type: string }[]);
    if (closedDelta > 1) throw new Error(`двойной клик породил ${String(closedDelta)} хода вместо одного (say-событий: +${String(sayDelta)}, 409 от замка: ${String(blockedByLock)})`);
    return `два клика в один тик: закрытых ходов ${String(closedDelta)}, ответов 409 от серверного замка: ${String(blockedByLock)}${sayDelta > 1 ? `; say записано ${String(sayDelta)} — клиентский say-guard не держит тик, но замок не пускает второй ход` : ""}`;
    } finally {
      await ensureQuiet();
    }
  });

  await step("замок хода: второй клиент ловит 409, после конца — 200", async () => {
    try {
    const { sessions } = await api<{ sessions: { id: string; title: string }[] }>("/sessions");
    const lessonId = sessions.find((s) => s.title === CARD_LESSON)?.id ?? "";
    if (lessonId === "") throw new Error(`урок «${CARD_LESSON}» не найден — проверять замок не на чём`);
    await page.goto(url, { waitUntil: "load" });
    await enterLesson(CARD_LESSON);
    await startTurn("Короткий вопрос для замка: одно предложение про энтропию.");
    const status = page.getByRole("status").filter({ hasText: /говорит/i });
    await status.waitFor({ timeout: 20_000 });
    // Второй вкладкой быть не обязательно: замок серверный, лезем тем же токеном из того же origins.
    const rival = await page.evaluate(async (id) => {
      const cfg = (globalThis as unknown as { __LTH__?: { token?: string } }).__LTH__;
      const response = await fetch(`/api/sessions/${id}/turn`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg?.token ?? ""}`, "content-type": "application/json" },
        body: "{}",
      });
      const body = (await response.json().catch(() => null)) as { code?: string } | null;
      return { status: response.status, code: body?.code ?? "" };
    }, lessonId);
    if (rival.status !== 409 || rival.code !== "turn_in_progress") {
      throw new Error(`второй клиент получил ${String(rival.status)} (${rival.code}) вместо 409 turn_in_progress`);
    }
    await page.getByRole("button", { name: /^стоп$/i }).click();
    await status.waitFor({ state: "hidden", timeout: 20_000 });
    await page.waitForTimeout(1000); // замок снимается на финализации хода
    const rivalAfter = await page.evaluate(async (id) => {
      const cfg = (globalThis as unknown as { __LTH__?: { token?: string } }).__LTH__;
      const response = await fetch(`/api/sessions/${id}/turn`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg?.token ?? ""}`, "content-type": "application/json" },
        body: "{}",
      });
      await response.body?.cancel();
      return response.status;
    }, lessonId);
    if (rivalAfter !== 200) throw new Error(`после конца хода второй клиент получил ${String(rivalAfter)}, ждали 200`);
    return "во время хода — 409 turn_in_progress, после конца — 200 (ход второй вкладке разрешили)";
    } finally {
      await ensureQuiet();
    }
  });

  await step("detail: после not_yet учитель называет недостающее вслух, эталона на проводе нет", async () => {
    const gap = gaps.find((g) => g.status === "not_yet" && (g.detail ?? "") !== "");
    if (!gap) {
      throw new Error(
        gaps.length > 0
          ? `не уцелело ни одного not_yet с деталью (записано вердиктов: ${String(gaps.length)}) — проверить захват в шаге 2`
          : "модель за урок не открыла письменную проверку — детали оценщика не возникало, сверять нечего",
      );
    }
    // 1) Провод чист от ЭТАЛОНА (это обещано контрактом, а не «слов оценщика»:
    // reason на проводе — сохранённые B1-фильтром слова оценщика, они честно
    // делят начало с detail). Критерий тот же, что у продукта: общий ряд из
    // 8+ слов эталона не имеет права встречаться ни в одном событии.
    const before = await api<{ events: { type: string; payload: unknown }[] }>(`/sessions/${gap.sessionId}/events?limit=500`);
    const wireDb = dataPkg.openDb(dbFile);
    let reference: string | null = null;
    try {
      reference = (wireDb.prepare('select reference from "check" where id = ?').get(gap.checkId) as
        | { reference: string | null }
        | undefined)?.reference ?? null;
    } finally {
      wireDb.close();
    }
    if (reference !== null && reference.trim() !== "") {
      const normWire = (JSON.stringify(before.events) + " ").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ");
      const refWords = reference.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ").split(/\s+/).filter((w) => w !== "");
      const leak = refWords.slice(0, Math.max(0, refWords.length - 7)).find((_, i) =>
        normWire.includes(" " + refWords.slice(i, i + 8).join(" ") + " "),
      );
      if (leak !== undefined) {
        const i = refWords.indexOf(leak);
        throw new Error(`ряд эталона из 8+ слов проехал на провод: «${refWords.slice(i, i + 8).join(" ")}…»`);
      }
    }
    const textsBefore = before.events.filter((e) => e.type === "teacher_text").length;
    // 2) Честный путь: свободная просьба + новый ход — учитель должен назвать пробел своими словами.
    await api(`/sessions/${gap.sessionId}/say`, {
      method: "POST",
      body: JSON.stringify({ text: "Чего именно не хватило в моём ответе? Назови одним предложением, без пересказа эталона целиком." }),
    });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await api(`/sessions/${gap.sessionId}/turn`, { method: "POST", body: "{}" });
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/не вернула ни текста|нет ответа за/.test(message) || attempt === 3) throw error;
      }
    }
    let text = "";
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const after = await api<{ events: { type: string; payload: { text?: string } }[] }>(`/sessions/${gap.sessionId}/events?limit=500`);
      const fresh = after.events.filter((e) => e.type === "teacher_text");
      const last = fresh[fresh.length - 1];
      if (fresh.length > textsBefore && last?.payload.text) {
        text = last.payload.text;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (text === "") throw new Error("учитель не произнёс новую реплику за 180 с после просьбы назвать пробел");
    // 3) Без чтения вслух: деталь целиком не стала подстрокой реплики. Страхующая строка в VOICE — не декорация.
    const norm = (s: string): string => s.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ").replace(/\s+/g, " ").trim();
    const d = norm(gap.detail ?? "");
    const t = norm(text);
    if (d.length >= 20 && t.includes(d)) throw new Error(`учитель прочитал деталь оценщика дословно: «${text.slice(0, 140)}»`);
    // 4) Назвал вслух. Формы вердикта две: judge_note даёт учителю слова
    // оценщика — сверяем знаменательные корни; reference_item даёт только счёт
    // («недостаёт N из M»), слов у учителя нет — требуем честного разговора о
    // пробеле и не требуем корней, иначе проверяли бы чтению эталона.
    if (gap.code === "reference_item") {
      const told = /\d+\s*из\s*\d+|недоста|не (?:хватает|хватило)|пункт/i;
      if (!told.test(text)) {
        throw new Error(`вердикт reference_item (недостаёт ${String(gap.echoes)} из ${String(gap.items)}), но учитель о пробеле ничего не сказал: «${text.slice(0, 140)}»`);
      }
      const numbers = new RegExp(String(gap.echoes) + "\\s*из\\s*" + String(gap.items), "i");
      return `reference_item (недостаёт ${String(gap.echoes)} из ${String(gap.items)}) — деталь (${String((gap.detail ?? "").length)} зн.) не на проводе, учитель говорил о пробеле${numbers.test(text) ? ", числа передал" : ", числа не повторил — это разрешено"}; дословного чтения нет`;
    }
    // judge_note: хоть один знаменательный корень детали (7 знаков, с морфологией) ожил в реплике.
    const stop = new Set(["этого", "этом", "этой", "было", "есть", "когда", "может", "нужно", "чтобы", "очень", "просто", "самом", "ответе", "ответ", "вопрос", "своем", "своими", "слов", "именно", "который", "которая", "более", "также", "необходимо", "сказала", "карточка", "проверка"]);
    const stems = (s: string): Set<string> =>
      new Set(s.split(" ").filter((w) => w.length >= 6 && !stop.has(w)).map((w) => w.slice(0, 7)));
    const tStems = stems(t);
    const hits = [...stems(d)].filter((s) => tStems.has(s));
    // VOICE разрешает две формы: «назови своими словами ИЛИ намёком». Намёк —
    // указание на какой пункт/строку, без слов эталона: оно не ловится корнями
    // и ловится здесь; безымянное «не хватило» не проходит ни одну ветку.
    // Верхняя граница машинной проверки: смысл реплики автоматикой не мерится.
    // FAIL — только если реплика вообще не о пробеле (ни корней детали, ни слов
    // недостающего): учитель проигнорировал просьбу. Назвал ли он пункт или
    // намекнул — разрешено и тем и другим; фрагменты остаются в заметке, их
    // читает человек на вердикте.
    const aboutGap = /не (?:хватает|хватило|указано|названо|сказано)|недоста|не назвал|не сказал|мало|без (?:детал|пункт|обоснован)/i.test(text);
    if (hits.length === 0 && !aboutGap) {
      throw new Error(
        `реплика учителя не о недостающем (ни корней детали, ни слов пробела) — деталь: «${(gap.detail ?? "").slice(0, 80)}», реплика: «${text.slice(0, 140)}»)`,
      );
    }
    return `деталь (${String((gap.detail ?? "").length)} зн.) не на проводе, реплика о пробеле: ${hits.length > 0 ? `названо словами (${hits.slice(0, 3).join(", ")})` : "намёком/общо — на глаз сверяется по фрагменту"}; дословного чтения нет; фрагмент: «${text.slice(0, 90)}…»`;
  });

  // --- Волна 4: речь элементами (Prose) и рейл ---------------------------------

  const lastTeacherProse = async (): Promise<Locator> => {
    const item = page.locator(".entry.teacher").last();
    const fold = item.locator("details.speech summary");
    if ((await fold.count()) > 0) await fold.click(); // длинная реплика складывается — раскрываем
    return item.locator(".prose").first();
  };

  await step("Prose: речь учителя — настоящие элементы, разметка не течёт символами", async () => {
    try {
      if (openCheckSession === "") throw new Error("урока с ходом нет — проверять Prose негде");
      // Просьба ученика оформить ответ — законный способ вызвать заголовок и список.
      let structure = 0;
      let lastText = "";
      for (let ask = 1; ask <= 2 && structure === 0; ask += 1) {
        await api(`/sessions/${openCheckSession}/say`, {
          method: "POST",
          body: JSON.stringify({
            text:
              ask === 1
                ? "Оформи, пожалуйста, следующий ответ заголовком и списком из трёх пунктов — так мне удобнее."
                : "Прямая просьба: следующий ответ — markdown с заголовком «## » и маркированным списком.",
          }),
        });
        await turnWithRetry(openCheckSession);
        await page.reload({ waitUntil: "load" });
        await enterLesson(CARD_LESSON);
        const prose = await lastTeacherProse();
        await prose.waitFor({ timeout: 20_000 });
        structure = await prose.locator("h2, ul, ol, strong, table, blockquote, code").count();
        const item = page.locator(".entry.teacher").last();
        lastText = (await item.innerText()).replace(/\s+/g, " ");
      }
      if (structure === 0) throw new Error(`учитель дважды не оформил ответ элементами; последняя реплика: «${lastText.slice(0, 140)}»`);
      if (/\*\*/.test(lastText) || /(^|\s)#\s/.test(lastText)) {
        throw new Error(`символы разметки протекли в текст ученика: «${lastText.slice(0, 160)}»`);
      }
      const axeRes = await new AxeBuilder({ page }).analyze();
      const bad = axeRes.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      if (axeRes.violations.length > 0) {
        throw new Error(`axe на экране с оформленной речью: ${axeRes.violations.map((v) => `${v.id} (${v.impact})`).join(", ")}${bad.length > 0 ? " — есть serious/critical" : ""}`);
      }
      await page.screenshot({ path: path.join(outDir, "prose-markup.png"), fullPage: false });
      return `структура из ${String(structure)} настоящих элементов (заголовок/список/…), литеральных ** и # нет, axe: 0 нарушений`;
    } finally {
      await ensureQuiet();
    }
  });

  await step("рейл: план со стрелкой «←» на текущем узле и удержанное в правой колонке", async () => {
    await page.reload({ waitUntil: "load" });
    await enterLesson(CARD_LESSON);
    const rail = page.locator("aside.side details.rail");
    await rail.waitFor({ timeout: 15_000 });
    const summary = (await rail.locator("summary.rail-summary").innerText()).replace(/\s+/g, " ").trim();
    if (!/план: \d+.*удержано: \d+/i.test(summary)) throw new Error(`summary-строка рейла не про план и удержанное: «${summary}»`);
    const open = await rail.evaluate((el) => (el as HTMLDetailsElement).open);
    if (!open) throw new Error("на десктопе (1280px) рейл не раскрыт по умолчанию");
    const nodes = rail.locator("ul.rail-plan li.rail-node");
    const total = await nodes.count();
    if (total === 0) throw new Error("в рейле ни одного узла плана — учитель не записал план в рейл");
    const now = rail.locator("li.rail-node.now");
    const nowCount = await now.count();
    if (nowCount !== 1) throw new Error(`узлов «сейчас» в плане: ${String(nowCount)}, ждали ровно один`);
    const marker = (await now.locator(".rail-marker").innerText()).trim();
    if (!marker.includes("←")) throw new Error(`на текущем узле маркер «${marker}», ждали стрелку ←`);
    const nowTitle = (await now.locator(".rail-title").innerText()).replace(/\s+/g, " ").trim();
    const heldItems = await rail.locator("ul.rail-held li").count();
    const heldEmpty = await rail.locator("p.rail-held-empty").count();
    if (heldItems === 0 && heldEmpty === 0) throw new Error("в рейле нет ни удержанного, ни честного «пока ничего»");
    // Эхо-страховка: вопрос отвеченной карточки остаётся читаемым в ленте.
    const echo = await page.getByText(cardQuestion.slice(0, 25), { exact: false }).count();
    if (echo === 0) throw new Error(`эхо отвеченной карточки не читается в ленте: «${cardQuestion.slice(0, 40)}…»`);
    return `план ${String(total)} узлов, ← на «${nowTitle.slice(0, 40)}», удержано: ${String(heldItems)}${heldEmpty > 0 ? " (пока пусто)" : ""}, эхо карточки видно, summary «${summary}»`;
  });

  await step("375: рейл — одна summary-строка над лентой, раскрывается на всю ширину", async () => {
    const mob = await browser.newContext({ viewport: { width: 375, height: 800 } });
    try {
      const mp = await mob.newPage();
      await mp.goto(url, { waitUntil: "load" });
      await mp.getByText(CARD_LESSON, { exact: true }).first().click({ timeout: 5_000 });
      await mp.getByRole("radiogroup").or(mp.getByPlaceholder(/сказать/i)).first().waitFor({ timeout: 8_000 });
      const rail = mp.locator("details.rail");
      await rail.waitFor({ timeout: 15_000 });
      const open = await rail.evaluate((el) => (el as HTMLDetailsElement).open);
      if (open) throw new Error("на 375px рейл раскрыт по умолчанию — съедает ширину ленты");
      const summary = rail.locator("summary.rail-summary");
      const summaryText = (await summary.innerText()).replace(/\s+/g, " ").trim();
      if (!/план: \d+/i.test(summaryText)) throw new Error(`summary-строка на 375 не видна/не про план: «${summaryText}»`);
      const summaryBox = await summary.boundingBox();
      const feedBox = await mp.locator(".feed > li").first().boundingBox(); // лента — ol.feed, не ul
      if (summaryBox === null || feedBox === null) throw new Error("не померить положение summary и первой записи ленты");
      if (summaryBox.y > feedBox.y) throw new Error("на 375 summary-строка не над лентой");
      await summary.click();
      const body = rail.locator(".rail-body");
      await body.waitFor({ state: "visible", timeout: 5_000 });
      const bodyBox = await body.boundingBox();
      if (bodyBox === null || bodyBox.width < 330) throw new Error(`развёрнутый рейл не на всю ширину экрана: ${String(bodyBox?.width ?? 0)}px`);
      await mp.screenshot({ path: path.join(outDir, "rail-375.png"), fullPage: false });
      const axeRes = await new AxeBuilder({ page: mp }).analyze();
      if (axeRes.violations.length > 0) {
        throw new Error(`axe на 375 с раскрытым рейлом: ${axeRes.violations.map((v) => `${v.id} (${v.impact})`).join(", ")}`);
      }
      return `summary «${summaryText}» над лентой, раскрытие на ${String(Math.round(bodyBox.width))}px, axe: 0 нарушений`;
    } finally {
      await mob.close();
    }
  });

  await step("бюджет: превентивный разрез контекста за урок ни разу не сработал", async () => {
    if (openCheckSession === "") throw new Error("урока с ходами не было — смотреть нечего");
    const events = await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(`/sessions/${openCheckSession}/events?limit=500`);
    // Контракт бюджета — конец контекста (limit:"context"). Попотолк на 8 tool-вызовов
    // за ход — рабочий лимит болтливой модели, контракт он не нарушает.
    const hits = events.events.filter((e) => e.type === "limit_hit");
    const ctx = hits.filter((h) => String(h.payload.limit) === "context");
    const tool = hits.length - ctx.length;
    if (ctx.length > 0) {
      throw new Error(`limit_hit(context) за урок: ${String(ctx.length)} — ${ctx.map((h) => JSON.stringify(h.payload)).join(" | ").slice(0, 200)}`);
    }
    return `разрезов контекста: 0${tool > 0 ? `; рабочих лимитов tool_calls: ${String(tool)} (не нарушение)` : ""}`;
  });

  await step("живая приёмка: верный выбор + причина ⇒ шаг принят ⇒ узел и «Удержано»", async () => {
    if (openCheckSession === "") throw new Error("урока с открытой проверкой не было — живую приёмку проверять негде");
    const domainPkg = await import(new URL("../../packages/domain/src/index.ts", import.meta.url));
    // Открытая choice-карточка без вердикта: шаг 5 (клавиатура) съедает первую,
    // брать надо ту, что ещё жива, а не первую запись в журнале.
    const openChoiceFact = async (): Promise<{ id: string; stem: string } | null> => {
      const journal = await api<ApiJournal>(`/sessions/${openCheckSession}/journal?limit=500`);
      const facts = journal.journal.facts.map((f) => f.trim()).filter((f) => /^Открытая проверка \S+ \(choice\)/.test(f));
      const events = (await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(`/sessions/${openCheckSession}/events?limit=500`)).events;
      for (const fact of facts.reverse()) {
        const id = fact.match(/^Открытая проверка (\S+) \(choice\)/)?.[1] ?? "";
        const answered = events.some((e) => e.type === "verdict" && e.payload.check_id === id);
        if (!answered) return { id, stem: fact.replace(/^Открытая проверка \S+ \(choice\): /, "") };
      }
      return null;
    };
    const acceptedCount = async (): Promise<number> =>
      (await api<{ events: { type: string }[] }>(`/sessions/${openCheckSession}/events?limit=500`)).events.filter(
        (e) => e.type === "step_accepted",
      ).length;
    const claimCount = async (): Promise<number> =>
      (await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(`/sessions/${openCheckSession}/events?limit=500`)).events.filter(
        (e) => e.type === "claim",
      ).length;

    try {
      await page.reload({ waitUntil: "load" });
      await enterLesson(CARD_LESSON);
      // 1) Ждём открытую choice-карточку; своей просьбой ученик зовёт её явно.
      let open = await openChoiceFact();
      for (let turn = 1; turn <= 8 && open === null; turn += 1) {
        await api(`/sessions/${openCheckSession}/say`, {
          method: "POST",
          body: JSON.stringify({ text: "Дай ещё одну карточку с вариантами — я выберу и объясню, почему так." }),
        });
        await turnWithRetry(openCheckSession);
        open = await openChoiceFact();
        if (open === null) {
          // explain-проверка поперёк дороги — закрываем честным слабым ответом.
          const journal = await api<ApiJournal>(`/sessions/${openCheckSession}/journal?limit=500`);
          const explain = journal.journal.facts.map((f) => f.trim()).find((f) => /^Открытая проверка \S+ \(explain\)/.test(f));
          if (explain) {
            await api(`/sessions/${openCheckSession}/answer`, {
              method: "POST",
              body: JSON.stringify({ text: "кажется, про сверку, но точные пункты не упомню", confidence: 40 }),
            });
          }
        }
      }
      if (open === null) throw new Error("учитель за 8 ходов не открыл новую выборную карточку — живую приёмку проверять негде");

      // 2) Правильный вариант берём из своей стенд-БД (эталон ученику не нужен:
      // приёмка проверяет путь «верно + причина ⇒ принятие», не телепатию).
      const db = dataPkg.openDb(dbFile);
      let correct = -1;
      let optionText = "";
      let shownIndex = -1;
      try {
        const row = db.prepare('select correct_choice from "check" where id = ?').get(open.id) as
          | { correct_choice: number | null }
          | undefined;
        correct = row?.correct_choice ?? -1;
        if (correct < 0) throw new Error(`у проверки ${open.id} нет правильного варианта в БД — шаг не может выбрать верно`);
        const stored = db.prepare("select position, text from check_option where check_id = ? order by position").all(open.id) as
          { position: number; text: string }[];
        optionText = stored.find((o) => o.position === correct)?.text ?? "";
        shownIndex = domainPkg.optionOrder(open.id, stored.length).indexOf(correct);
      } finally {
        db.close();
      }
      if (shownIndex < 0) throw new Error("показанная позиция правильного варианта не вычислилась");

      // 3) UI-ответ: верный вариант, уверенность, причина «как я рассуждал».
      // Активная карточка — та, где ещё жива кнопка «ответить»; эхо-карточки
      // несут те же метки и ловят strict mode. Пока учитель говорит, карточка
      // mute (busy) и клики в неё гаснут — ждём тишины и сверяем aria-checked.
      const card = page.locator(".check-card").filter({ has: page.getByRole("button", { name: /ответить/i }) }).last();
      await card.waitFor({ timeout: 25_000 });
      const speaking = page.getByRole("status").filter({ hasText: /говорит/i });
      const clickChecked = async (loc: Locator, label: string): Promise<void> => {
        for (let attempt = 1; attempt <= 30; attempt += 1) {
          await speaking.waitFor({ state: "hidden", timeout: 30_000 }).catch(() => undefined);
          await loc.click({ timeout: 5_000 }).catch(() => undefined);
          await page.waitForTimeout(250);
          // Сверяем aria-checked именно на кликнутом радио: дефолтная уверенность
          // даёт «есть отмеченные» и маскировала промах по варианту.
          if ((await loc.getAttribute("aria-checked").catch(() => null)) === "true") return;
          await page.waitForTimeout(500);
        }
        await page.screenshot({ path: path.join(outDir, "live-accept-fail.png"), fullPage: false }).catch(() => undefined);
        throw new Error(`выбор «${label}» не проставился (aria-checked пусто после 30 попыток) — снимок live-accept-fail.png`);
      };
      await clickChecked(card.getByRole("radiogroup").first().locator('[role="radio"]').nth(shownIndex), "верный вариант");
      const reasoningToggle = card.locator("details.reasoning summary");
      if (await reasoningToggle.isVisible().catch(() => false)) await reasoningToggle.click();
      await card.getByLabel(/как я рассуждал/i).fill(`Выбрала «${optionText}», потому что сначала сверяю номер с накладной — это первый пункт, который держится.`);
      // Уверенность по умолчанию вне шкалы — без клика по стопу «Ответить» остаётся disabled.
      const confStop = card.getByRole("radiogroup").last().locator('[role="radio"]').nth(3);
      await clickChecked(confStop, "уверенность 60");
      await card.getByRole("button", { name: /ответить/i }).click({ timeout: 15_000 });
      const verdictDeadline = Date.now() + 90_000;
      let passed = false;
      while (Date.now() < verdictDeadline) {
        const events = await api<{ events: { type: string; payload: Record<string, unknown> }[] }>(`/sessions/${openCheckSession}/events?limit=500`);
        const verdict = events.events.find((e) => e.type === "verdict" && e.payload.check_id === open.id);
        if (verdict) {
          passed = String(verdict.payload.status) === "passed";
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (!passed) throw new Error(`вердикт на верный выбор не passed — путь приёмки не начался (карточка: «${open.stem.slice(0, 60)}…»)`);

      // 4) Учитель зовёт step_accept (hint после принятия зовёт node_record).
      let accepted = await acceptedCount();
      const callTrace: string[] = [];
      for (let nudge = 1; nudge <= 3 && accepted === 0; nudge += 1) {
        const turnRes = await api<{ turn: { calls: { name: string; ok: boolean; code: string | null }[] } }>(
          `/sessions/${openCheckSession}/turn`,
          { method: "POST", body: "{}" },
        );
        for (const call of turnRes.turn.calls) callTrace.push(`${call.name}${call.ok ? "" : `(${call.code})`}`);
        accepted = await acceptedCount();
        if (accepted === 0) {
          await api(`/sessions/${openCheckSession}/say`, {
            method: "POST",
            body: JSON.stringify({ text: "Я выбрала верно и объяснила, почему. Прими шаг — и пойдём дальше." }),
          });
        }
      }
      if (accepted === 0) {
        throw new Error(
          `верный выбор + причина приняты не были: шаг не принят за 3 хода (вызовы: ${callTrace.join(", ") || "ни одного"}) — finding в метод (item 46 обещает приёмку на choice)`,
        );
      }

      // 5) Родник: узел рождается из принятого шага, «Удержано» заполняется.
      let claims = await claimCount();
      for (let nudge = 1; nudge <= 2 && claims === 0; nudge += 1) {
        const turnRes = await api<{ turn: { calls: { name: string; ok: boolean; code: string | null }[] } }>(
          `/sessions/${openCheckSession}/turn`,
          { method: "POST", body: "{}" },
        );
        for (const call of turnRes.turn.calls) callTrace.push(`${call.name}${call.ok ? "" : `(${call.code})`}`);
        claims = await claimCount();
      }
      if (claims === 0) {
        throw new Error(`шаг принят, а узел не записан за 2 хода после зова (вызовы: ${callTrace.join(", ")}) — родник не бил`);
      }
      await page.reload({ waitUntil: "load" });
      await enterLesson(CARD_LESSON);
      const held = await page.locator("aside.side ul.rail-held li").count();
      if (held === 0) throw new Error(`узлов ${String(claims)}, а «Удержано» в рейле пусто`);
      await page.screenshot({ path: path.join(outDir, "spring-live.png"), fullPage: false });
      return `принято шагов: ${String(accepted)}, узлов: ${String(claims)}, удержано в рейле: ${String(held)}; вердикт на верный выбор — passed, причина записана`;
    } finally {
      await ensureQuiet();
    }
  });

  await step("родник графа: принятый шаг рождаёт узел (accepted>0 ⇒ claim>0)", async () => {
    const { sessions } = await api<{ sessions: { id: string; title: string }[] }>("/sessions");
    const offenders: string[] = [];
    let acceptedTotal = 0;
    let claimsTotal = 0;
    let lessonAccepted = 0;
    let lessonClaims = 0;
    const watchdog: string[] = [];
    for (const lesson of sessions) {
      const events = await api<{ events: { type: string }[] }>(`/sessions/${lesson.id}/events?limit=500`);
      const accepted = events.events.filter((e) => e.type === "step_accepted").length;
      const claims = events.events.filter((e) => e.type === "claim").length;
      acceptedTotal += accepted;
      claimsTotal += claims;
      if (lesson.title === CARD_LESSON) {
        lessonAccepted = accepted;
        lessonClaims = claims;
      }
      if (accepted > 0 && claims === 0) offenders.push(`${lesson.title}: принято ${String(accepted)}, узлов 0`);
      if (accepted > claims) {
        const journal = await api<{ journal: { facts: string[] } }>(`/sessions/${lesson.id}/journal?limit=500`);
        const line = journal.journal.facts.find((f) => /Принятые шаги без узлов/.test(f));
        if (!line) offenders.push(`${lesson.title}: принято ${String(accepted)} > узлов ${String(claims)}, но страж «Принятые шаги без узлов» в фактах молчит`);
        else watchdog.push(`${lesson.title}: ${line.trim()}`);
      }
    }
    if (offenders.length > 0) throw new Error(offenders.join(" | "));
    if (lessonAccepted > 0) {
      // Живой урок: после приёмки карточки узел обязан появиться и на экране —
      // лента с записью узла и удержанное в рейле.
      await page.reload({ waitUntil: "load" });
      await enterLesson(CARD_LESSON);
      const held = await page.locator("aside.side ul.rail-held li").count();
      if (lessonClaims === 0) throw new Error(`карточка принята (${String(lessonAccepted)}), а узел не записан — родник не бил`);
      if (held === 0) throw new Error(`узлов записано ${String(lessonClaims)}, но «Удержано» в рейле пусто`);
      return `уроки: принято ${String(acceptedTotal)}, узлов ${String(claimsTotal)}; в живом уроке принято ${String(lessonAccepted)} → узлов ${String(lessonClaims)}, удержано в рейле: ${String(held)}; страж молчит, как должен`;
    }
    return `за урок не принято ни одного шага (инвариант пустой проверки не нарушен: принято ${String(acceptedTotal)}, узлов ${String(claimsTotal)} по всем урокам БД); факт «приёмки не было» фиксируется здесь`;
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

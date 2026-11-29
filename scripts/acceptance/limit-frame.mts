// Кадр двух limit_hit подряд (спец-наблюдение Sentry, хендофф 71a78a0).
// Живой сервер + живая модель; лимит контекста закручивается В ЭТОМ СТЕНДЕ:
// файл продукта патчится sed'ом и возвращается обратно в finally. Без явного
// LTH_PATCH_LIMITS=1 скрипт отказывается трогать исходники — защита от выстрела
// в собственную ногу на чужом дереве.
//
//   LTH_PATCH_LIMITS=1 LLM_BASE_URL=... LLM_MODEL=... LLM_API_KEY=... \
//     node scripts/acceptance/limit-frame.mts
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

if (!["1", "on", "true"].includes((process.env.LTH_PATCH_LIMITS ?? "").trim().toLowerCase())) {
  console.error("нужен LTH_PATCH_LIMITS=1: скрипт патчит packages/domain/src/method.ts (лимит контекста) и возвращает обратно");
  process.exit(2);
}
const smallTokens = Number(process.env.LTH_SMALL_CONTEXT_TOKENS ?? "800");
if (!Number.isInteger(smallTokens) || smallTokens < 200) {
  console.error("LTH_SMALL_CONTEXT_TOKENS — целое не меньше 200");
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = process.env.LTH_ACCEPT_OUT ?? "/tmp/lth-limit-frame";
const methodFile = path.join(root, "packages/domain/src/method.ts");
const apiToken = randomUUID().replace(/-/g, "");
mkdirSync(outDir, { recursive: true });

const original = readFileSync(methodFile, "utf8");
const patched = original.replace(/contextTokens: 20000/, `contextTokens: ${String(smallTokens)}`);
if (patched === original) {
  console.error("не нашли «contextTokens: 20000» в method.ts — лимит переехал, правь скрипт");
  process.exit(2);
}
writeFileSync(methodFile, patched);
console.log(`лимит контекста закручен: 20000 → ${String(smallTokens)} (вернём обратно в finally)`);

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

let server: ChildProcess | null = null;
const browser = await chromium.launch();
const dataDir = mkdtempSync(path.join(tmpdir(), "lth-limit-"));
let failed = "";

try {
  const port = await freePort();
  server = spawn(process.execPath, ["packages/server/src/main.ts"], {
    cwd: root,
    env: {
      ...process.env,
      LTH_PORT: String(port),
      LTH_DB: path.join(dataDir, "limit.db"),
      LTH_TOKEN: apiToken,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const url = await new Promise<string>((resolve, reject) => {
    const onData = (chunk: string): void => {
      log += chunk;
      const ready = /LTH_READY url=(\S+)/.exec(log);
      if (ready?.[1]) resolve(ready[1]);
    };
    server?.stdout?.setEncoding("utf8");
    server?.stderr?.setEncoding("utf8");
    server?.stdout?.on("data", onData);
    server?.stderr?.on("data", onData);
    setTimeout(() => reject(new Error(`сервер не поднялся:\n${log}`)), 20_000);
  });

  const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${url}/api${p}`, {
      ...init,
      headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!response.ok) throw new Error(`${String(response.status)} ${p}: ${(await response.text()).slice(0, 160)}`);
    return (await response.json()) as T;
  };
  const turnSafe = async (id: string): Promise<string> => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const r = await api<{ turn: { stopped: string; limit: string | null } }>(`/sessions/${id}/turn`, { method: "POST", body: "{}" });
        return `${r.turn.stopped}${r.turn.limit ? `:${r.turn.limit}` : ""}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/не вернула ни текста|нет ответа за/.test(message) || attempt === 3) throw error;
      }
    }
    return "";
  };

  // Урок до двух limit_hit подряд: закрученный лимит режет ход после первого
  // инструмента, значит лимиты прилетят часто; между ходами — живые реплики.
  const sayings = [
    "картонка: номер и дата спереди, три отметки сзади",
    "сверяю номер с накладной, потом смотрю сколы",
    "цифры не сходятся — карточка назад в стопку",
    "партию с браком возвращаю целиком",
    "штамп только после сверки",
  ];
  const created = await api<{ session: { id: string } }>("/sessions", {
    method: "POST",
    body: JSON.stringify({ title: "Два limit_hit" }),
  });
  const id = created.session.id;
  const hits = async (): Promise<number> =>
    (await api<{ events: { type: string }[] }>(`/sessions/${id}/events?limit=500`)).events.filter((e) => e.type === "limit_hit").length;

  let outcome = "";
  for (let turn = 1; turn <= 12; turn += 1) {
    outcome = await turnSafe(id);
    const n = await hits();
    if (n >= 2) break;
    await api(`/sessions/${id}/say`, { method: "POST", body: JSON.stringify({ text: sayings[turn % sayings.length] }) });
  }
  if ((await hits()) < 2) throw new Error(`двух limit_hit не набрали за 12 ходов (исход последнего хода: ${outcome})`);

  // Кадруем экран урока: кнопка «продолжить» обязана быть одна и только под
  // последним пределом — старые записи предела не обрастают кнопками.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load" });
  await page.getByText("Два limit_hit", { exact: true }).first().click({ timeout: 5_000 });
  const notes = page.locator(".feed > li", { hasText: /предел хода/i });
  await notes.first().waitFor({ timeout: 10_000 });
  const noteCount = await notes.count();
  const hints = page.locator("p.limit-continue");
  const hintCount = await hints.count();
  if (hintCount !== 1) throw new Error(`кнопка «продолжить» в кадре ${String(hintCount)} раз(а) при ${String(noteCount)} пределах — ждали ровно одну под последним`);
  const hintButton = hints.getByRole("button", { name: /продолжить/i });
  if ((await hintButton.count()) !== 1) throw new Error("в подсказке предела нет кнопки «продолжить»");
  const hintBox = await hints.boundingBox();
  const lastNote = await notes.last().boundingBox();
  if (hintBox === null || lastNote === null) throw new Error("не померить положение подсказки и последней записи предела");
  if (hintBox.y < lastNote.y) throw new Error("подсказка «продолжить» встала над записями предела — она обязана идти после последнего");
  await page.screenshot({ path: path.join(outDir, "limit-two-hits.png"), fullPage: false });

  // Фокус-проверка в живом уроке: клик по «продолжить» — activeElement на say-submit.
  await hintButton.click();
  const focusId = await page.evaluate(() => document.activeElement?.id ?? "");
  const stillSpeaking = await page
    .getByRole("status")
    .filter({ hasText: /говорит/i })
    .isVisible()
    .catch(() => false);
  if (focusId !== "say-submit") {
    throw new Error(`после клика «продолжить» activeElement='${focusId || "body"}', ждали say-submit${stillSpeaking ? " (ход при этом идёт)" : ""}`);
  }
  await page.getByRole("status").filter({ hasText: /говорит/i }).waitFor({ state: "hidden", timeout: 150_000 });
  const hitsAfter = await hits();
  const hintBack = await hints.count();
  const tailIsLimit =
    (
      (await api<{ events: { type: string }[] }>(`/sessions/${id}/events?limit=500`)).events.at(-1)?.type ?? ""
    ) === "limit_hit";
  if (tailIsLimit && hintBack !== 1) throw new Error("ход снова упёрся в предел, но «продолжить» не вернулась");
  if (!tailIsLimit && hintBack !== 0) throw new Error("ход дошёл до конца, а подсказка предела осталась на экране");

  const axeRes = await new AxeBuilder({ page }).analyze();
  await page.screenshot({ path: path.join(outDir, "limit-after-continue.png"), fullPage: false });
  if (axeRes.violations.length > 0) {
    throw new Error(`axe на экране предела: ${axeRes.violations.map((v) => `${v.id} (${v.impact})`).join(", ")}`);
  }
  console.log(
    `PASS  пределов в ленте: ${String(hitsAfter)}; «продолжить» ровно одна, под последним пределом; после клика фокус на say-submit, подсказка${tailIsLimit ? " вернулась (ход снова на пределе)" : " ушла (ход дошёл)"}; axe: 0 нарушений; снимки limit-two-hits.png / limit-after-continue.png`,
  );
} catch (error) {
  failed = error instanceof Error ? error.message : String(error);
  console.log(`FAIL  ${failed}`);
} finally {
  writeFileSync(methodFile, original);
  console.log(`method.ts возвращён к исходному (совпал: ${readFileSync(methodFile, "utf8") === original})`);
  await browser.close();
  server?.kill("SIGTERM");
}
process.exitCode = failed === "" ? 0 : 1;

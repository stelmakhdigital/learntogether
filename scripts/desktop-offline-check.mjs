// Проверка «без интернета»: собранное десктоп-приложение не должно звонить
// никуда, кроме петли. Модель вызывается только когда человек начинает ход,
// а шрифты, сервер и миграции лежат внутри пакета — здесь это доказывается
// записью всех запросов окна.
// Запуск: node scripts/desktop-offline-check.mjs [порт CDP]
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const binary = join(root, "apps", "desktop", "release", "linux-unpacked", "learntogether");
if (!existsSync(binary)) {
  console.error("пакет не собран — нечего проверять. Сначала: pnpm --filter @lth/desktop dist:linux");
  process.exit(1);
}

const CDP = process.argv[2] ?? "9335";
const { chromium } = await import("playwright");
const child = spawn(
  "xvfb-run",
  ["-a", binary, "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP}`],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
);
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));

const hosts = new Map();
const add = (url) => {
  let key;
  try {
    const parsed = new URL(url);
    key = `${parsed.protocol}//${parsed.host}`;
  } catch {
    key = `схема:${String(url).split(":")[0]}`;
  }
  hosts.set(key, (hosts.get(key) ?? 0) + 1);
};

let code = 1;
try {
  // готовности ждём по самому короткому признаку: окно с адресом на петле.
  // LTH_READY в stdout шелла для этого не нужен — он его пишет не всегда.
  let browser = null;
  const pages = [];
  for (let i = 0; i < 40 && pages.length === 0; i += 1) {
    await sleep(500);
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
    } catch {
      continue;
    }
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (page.url().startsWith("http://127.0.0.1")) pages.push(page);
      }
    }
    if (pages.length === 0) {
      await browser.close();
      browser = null;
    }
  }
  if (browser === null || pages.length === 0) throw new Error(`окно не открылось на петле: ${out.slice(-200)}`);
  for (const page of pages) {
    page.on("request", (request) => add(request.url()));
    page.on("websocket", (socket) => add(socket.url()));
  }
  await sleep(10000);
  await browser.close();
  const foreign = [...hosts.keys()].filter((host) => !host.includes("127.0.0.1") && !host.includes("localhost"));
  console.log("запросы собранного окна:", JSON.stringify(Object.fromEntries(hosts)));
  if (hosts.size === 0) {
    console.log("проверка слепа: окно не сделало ни одного запроса — интерфейс не загрузился");
  } else if (foreign.length > 0) {
    console.log("уходит наружу:", foreign.join(", "));
  } else {
    console.log("вне петли: нет — пакет живёт без интернета");
    code = 0;
  }
} catch (error) {
  console.log("проверка упала:", String(error instanceof Error ? error.message : error).slice(0, 200));
} finally {
  child.kill("SIGTERM");
  process.exit(code);
}

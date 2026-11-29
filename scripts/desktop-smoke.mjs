// Boots the real Electron window (under xvfb when there is no display), drives
// it over CDP and prints what a person would have seen. Exits non-zero on any
// mismatch, so a broken window cannot pass as "tests are green".
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A fixed debug port would let a leftover window answer for a new check, so
// the port is taken free on every run.
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const debugPort = Number(process.env.LTH_SMOKE_PORT ?? (await freePort()));
const shot = process.env.LTH_SMOKE_SHOT ?? "/tmp/lth-desktop.png";
const dataDir = mkdtempSync(path.join(tmpdir(), "lth-smoke-"));

function withTimeout(promise, seconds, what) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: не получилось за ${seconds} с`)), seconds * 1000);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

const appDir = path.join(root, "apps/desktop");
const args = [appDir, `--remote-debugging-port=${debugPort}`, "--no-sandbox"];
const useXvfb = process.env.LTH_SMOKE_XVFB !== "0";
const command = useXvfb ? "xvfb-run" : String(electronPath);
const commandArgs = useXvfb ? ["-a", String(electronPath), ...args] : args;

// Own process group: the shell, the server child and xvfb must die with the
// check, or the next run inherits their ports and their database.
const app = spawn(command, commandArgs, {
  cwd: root,
  env: { ...process.env, LTH_NO_SANDBOX: "1", LTH_DATA_DIR: dataDir, LTH_SMOKE_PORT: String(debugPort) },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});

function killGroup(signal) {
  try {
    process.kill(-app.pid, signal);
  } catch {
    /* группа уже разобрана */
  }
}

const log = [];
app.stdout.on("data", (chunk) => log.push(chunk.toString("utf8")));
app.stderr.on("data", (chunk) => log.push(chunk.toString("utf8")));
app.on("exit", (code) => log.push(`\nэлектрон завершился с кодом ${code}`));

function dumpLog() {
  console.error(log.join("").slice(-4000));
}

let browser = null;
let failed = null;

try {
  const endpoint = `http://127.0.0.1:${debugPort}`;
  await withTimeout(
    (async () => {
      for (let attempt = 0; attempt < 120; attempt += 1) {
        try {
          const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) });
          if (response.ok) return;
        } catch {
          /* окно ещё поднимается */
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error("окно не поднялось");
    })(),
    60,
    "окно Electron",
  );

  browser = await withTimeout(chromium.connectOverCDP(endpoint), 30, "подключение к окну");
  const page = await withTimeout(
    (async () => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        for (const context of browser.contexts()) {
          const found = context.pages().find((candidate) => candidate.url().startsWith("http://127.0.0.1:"));
          if (found) return found;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error("в окне нет страницы приложения");
    })(),
    40,
    "страница приложения",
  );

  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  let title = null;
  let empty = null;
  let listed = null;
  let count = null;
  try {
    title = await page.locator("h1").textContent();
    empty = await page.locator(".empty").textContent();
    await page.getByLabel("Новый урок").fill("Смоук-прогон окна");
    await page.getByRole("button", { name: "Новый урок" }).click();
    await page.waitForSelector(".list li", { timeout: 15_000 });
    listed = await page.locator(".list .row-title").first().textContent();
    count = await page.locator(".count").textContent();
  } catch (error) {
    // Without what the window actually said, a failed check is unfixable.
    const seen = await page.evaluate(() => document.body.innerText).catch(() => "<окно не отвечает>");
    console.error(`окно показало:\n${seen}\n`);
    if (consoleErrors.length > 0) console.error(`ошибки консоли: ${consoleErrors.join(" | ")}`);
    await page.screenshot({ path: shot }).catch(() => {});
    console.error(`снимок неудачи: ${shot}`);
    throw error;
  }
  await page.screenshot({ path: shot });

  const checks = [
    ["заголовок", title, "Учимся вместе"],
    ["пустое состояние", empty?.startsWith("Уроков пока нет"), true],
    ["урок в списке", listed, "Смоук-прогон окна"],
    ["счётчик", count, "Уроков: 1"],
    ["ошибки страницы", errors, []],
  ];

  for (const [what, got, want] of checks) {
    const ok = Array.isArray(want) ? got.length === want.length : got === want;
    console.log(`${ok ? "есть" : "нет"}  ${what}: ${JSON.stringify(got)}`);
    if (!ok) failed = `${what}: ожидалось ${JSON.stringify(want)}, видно ${JSON.stringify(got)}`;
  }
  console.log(`снимок: ${shot}`);
} catch (error) {
  failed = error instanceof Error ? error.message : String(error);
  dumpLog();
} finally {
  await browser?.close().catch(() => {});
  killGroup("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 700));
  killGroup("SIGKILL");
}

if (failed !== null) {
  console.error(`смоук не прошёл: ${failed}`);
  process.exit(1);
}
console.log("окно: сервер поднят, интерфейс отдан, запрос проходит, урок создан");

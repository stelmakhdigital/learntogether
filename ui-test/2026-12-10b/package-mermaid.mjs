// Пробитие собранного пакета: AppImage-дерево под xvfb, настоящая схема внутри
// настоящего окна. Дев-сервер пускает без токена, пакет — нет, поэтому токен
// берётся из sessionStorage (интерфейс сам переносит его из адреса окна), а
// запрос идёт с Bearer — как у api.ts.
//   pnpm --filter @lth/desktop dist:linux
//   node ui-test/2026-12-10b/package-mermaid.mjs
// База прогона — /tmp/lth-package-check.db, её не жалко.
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const BIN = "apps/desktop/release/linux-unpacked/learntogether";
const CDP = Number(process.env.CDP_PORT ?? 9344);
const PORT = Number(process.env.LTH_PORT ?? 8891);
const SHOTS = new URL("./shots/", import.meta.url).pathname;

// Порт чужой — прогон меряет не пакет, а то, что уже сидит на порту: год назад
// так окно пробы пережило свой прогон и отдавало интерфейс со старым кодом, а
// открывший его человек видел «сервер не принял ключ доступа».
const taken = await fetch(`http://127.0.0.1:${PORT}/health`).then(() => true).catch(() => false);
if (taken) {
  console.log(`FAIL  на :${PORT} уже кто-то отвечает — сначала снимите его (ss -lptnH "sport = :${PORT}")`);
  process.exit(1);
}

const child = spawn("xvfb-run", ["-a", BIN, "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP}`], {
  env: { ...process.env, LTH_PORT: String(PORT), LTH_DB: "/tmp/lth-package-check.db" },
  stdio: ["ignore", "ignore", "ignore"],
  // своя группа процессов: xvfb-run — только обёртка, SIGKILL ему оставляет
  // ELECTRON-приложение сиротой на порту (так и произошло 2026-12-18: окно
  // прожило 11 часов после прогона)
  detached: true,
});
const stop = () => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    /* группа уже снята */
  }
};
process.on("exit", stop);
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});

const up = async (ms) => {
  for (let i = 0; i < ms / 500; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return true;
    } catch {
      /* окно ещё поднимает сервер */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
if (!(await up(60_000))) {
  console.log("FAIL  пакет не поднялся за 60 с");
  stop();
  process.exit(1);
}

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(`127.0.0.1:${PORT}`));
if (page === undefined) {
  console.log("FAIL  окно пакета не найдено в CDP");
  stop();
  process.exit(1);
}
await page.waitForTimeout(2500);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 90)));

const said = await page.evaluate(async () => {
  const tok =
    Object.keys(sessionStorage)
      .filter((k) => k.toLowerCase().includes("token"))
      .map((k) => sessionStorage.getItem(k))[0] ?? "";
  const post = async (u, body) => {
    const r = await fetch(u, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const created = await post("/v1/sessions", { title: "Схема в пакете" });
  const id = created.json?.id ?? null;
  const scheme = ["```mermaid", "flowchart LR", '  A["вопрос"] --> B["проверка"]', '  B --> C["удержано"]', "```"].join("\n");
  const said = id === null ? null : await post(`/v1/sessions/${id}/say`, { text: scheme });
  return { created: created.status, said: said?.status ?? 0, id: String(id) };
});
console.log(`создано: ${said.created}, реплика со схемой: ${said.said}`);

await page.evaluate((id) => {
  location.hash = String(id);
}, said.id);
await page.waitForTimeout(5000);

const seen = await page.evaluate(() => ({
  diagrams: document.querySelectorAll("svg.mm-diagram, .mm-diagram svg").length,
  labels: [...document.querySelectorAll(".mm-diagram text, svg.mm-diagram text")].map((t) => t.textContent).slice(0, 3),
  leftovers: document.querySelectorAll(".mm-diagram script, .mm-diagram [onerror]").length,
}));
await page.screenshot({ path: SHOTS + "mermaid-package-1440.png" });

const pass =
  said.created === 201 && said.said === 201 && seen.diagrams === 1 && seen.leftovers === 0 && errors.length === 0;
console.log(`${pass ? "PASS" : "FAIL"}  схема в собранном пакете — ${JSON.stringify(seen)}`);
console.log(`      pageerrors: ${errors.length === 0 ? "нет" : errors.join(" | ")}`);
await browser.close();
stop();
process.exit(pass ? 0 : 1);

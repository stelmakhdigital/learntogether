/**
 * Плоская карта ВНУТРИ собранного окна: та же промера, что у flat-map.mjs,
 * но мишень — процесс из apps/desktop/release/linux-unpacked/, а не дев-сервер.
 *
 * Доказывает три вещи, которые flat-map доказать не мог:
 * 1. интерфейс в окне отдаётся из resources/ui пакета (ищем серверный процесс
 *    в /proc: у него LTH_UI_DIST указывает на resources/ui, и байты бандла,
 *    отданные по HTTP, совпадают по sha256 с файлом из пакета);
 * 2. фон карты ровный (медианы окон 40×40 в пяти зонах, разброс ≤ 0.5) и над
 *    картой не висит градиентная вуаль ::after — пороги один в один flat-map;
 * 3. слой территорий рисует (буфер = css-размер, pointer-events: none,
 *    непустых пикселей > 5000), а имена областей в бандле пакета красятся
 *    токеном --ink-faint, а не --ink-dim и не заглушкой #888.
 *
 *   node ui-test/2026-12-10b/package-flat.mjs     (нужен make pkg)
 *   NODES=… LTH_PORT=… CDP_PORT=… — перебиваются, по умолчанию 40 / 8898 / 9344
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { seedGraph } from "./fixture.mjs";

const BIN = "apps/desktop/release/linux-unpacked/learntogether";
const UI_RES = resolve("apps/desktop/release/linux-unpacked/resources/ui");
const PORT = Number(process.env.LTH_PORT ?? 8898);
const CDP = Number(process.env.CDP_PORT ?? 9344);
const NODES = Number(process.env.NODES ?? 40);
const DB = resolve(".tmp/package-flat.db");
const LOG = ".tmp/package-flat.log";
const SHOT = ".tmp/package-flat-window.png";
const B = `http://127.0.0.1:${PORT}`;

let child = null;
const stop = () => {
  if (child === null) return;
  try {
    process.kill(-child.pid, "SIGKILL"); // своя группа: xvfb-run + electron + сервер
  } catch {
    /* группа уже снята */
  }
};
const fail = (...lines) => {
  for (const l of lines) console.log(l);
  stop();
  process.exit(1);
};
process.on("exit", stop);
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});

if (!existsSync(BIN)) fail(`FAIL  нет собранного бинаря ${BIN} — сделай make pkg`);
mkdirSync(".tmp", { recursive: true });

// Порт чужой — прогон мерил бы не пакет: снимаем человека на порту до старта.
const busy = await fetch(`${B}/health`).then(() => true).catch(() => false);
if (busy) fail(`FAIL  на :${PORT} уже кто-то отвечает — снимите его (ss -lptnH "sport = :${PORT}")`);
const cdpBusy = await fetch(`http://127.0.0.1:${CDP}/json/version`).then(() => true).catch(() => false);
if (cdpBusy) fail(`FAIL  CDP-порт ${CDP} занят (smoke сидит на 9333? проверьте ss -lptnH "sport = :${CDP}")`);

const seeded = seedGraph(NODES, DB);
console.log(`посеяно: ${seeded.nodes} узлов / ${seeded.edges} связей в ${DB}`);

// Пакетное окно под xvfb — ровно как в package-mermaid: бинарь пакета,
// ELECTRON_RUN_AS_NODE поднимает сервер из resources/server/server.mjs.
const log = openSync(LOG, "w");
child = spawn("xvfb-run", ["-a", BIN, "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP}`], {
  env: { ...process.env, LTH_PORT: String(PORT), LTH_DB: DB },
  stdio: ["ignore", log, log],
  detached: true,
});

const up = async (ms) => {
  for (let i = 0; i < ms / 500; i += 1) {
    try {
      if ((await fetch(`${B}/health`)).ok) return true;
    } catch {
      /* окно ещё поднимает сервер */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
if (!(await up(60_000))) {
  fail("FAIL  пакетное окно не поднялось за 60 с", `      лог: ${LOG}`);
}

// ── доказательство «интерфейс из пакета», а не из apps/ui/dist ─────────────
// Сервер окна — дочерний процесс с cmdline resources/server/server.mjs; его
// окружение (LTH_UI_DIST) решает, откуда отдаётся /, — читаем его из /proc.
const findServer = () => {
  for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
      if (cmd.some((a) => a.endsWith("/linux-unpacked/resources/server/server.mjs"))) {
        const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        const uiDist = env.find((e) => e.startsWith("LTH_UI_DIST="))?.slice("LTH_UI_DIST=".length);
        return { pid: Number(pid), exe: cmd[0], uiDist };
      }
    } catch {
      /* процесс мог уже уйти — идём дальше */
    }
  }
  return null;
};
const server = findServer();
const servedHtml = await fetch(`${B}/`).then((r) => r.text()).catch(() => "");
const bundle = servedHtml.match(/index-[\w-]+\.js/)?.[0] ?? null;
const packedBundle = bundle === null ? null : join(UI_RES, "assets", bundle);
let shaServed = "";
let shaPacked = "";
if (packedBundle !== null && existsSync(packedBundle)) {
  shaServed = createHash("sha256").update(Buffer.from(await fetch(`${B}/assets/${bundle}`).then((r) => r.arrayBuffer()))).digest("hex");
  shaPacked = createHash("sha256").update(readFileSync(packedBundle)).digest("hex");
}
const okServe =
  server !== null &&
  server.uiDist === UI_RES &&
  bundle !== null &&
  shaServed !== "" &&
  shaServed === shaPacked;
console.log(
  `окно: сервер pid ${server?.pid ?? "?"} (${server?.exe ?? "?"}), LTH_UI_DIST=${server?.uiDist ?? "?"}`,
);
console.log(`интерфейс: / отдаёт ${bundle ?? "?"}, sha256 отданных байтов ${shaServed.slice(0, 12)}… ${shaServed === shaPacked && shaServed !== "" ? "=" : "≠"} файла пакета`);

// ── имена областей в бандле пакета ─────────────────────────────────────────
let okInk = false;
let okPhys = false;
let inkNote = "бандл не прочитан";
let physNote = "бандл не прочитан";
if (packedBundle !== null && existsSync(packedBundle)) {
  const js = readFileSync(packedBundle, "utf8");
  // краску имени видно по вызову fillText, которому непосредственно предшествует
  // fillStyle из cssVar(..., "--ink-faint") — в минификации это one-line цепочка
  const faintName = /fillStyle=[\w$]+\([\w$]+,"--ink-faint"\),[\w$]+\.fillText\(/.test(js);
  const dimAnywhere = js.includes('"--ink-dim"');
  const stubName = /,"#888"\),[\w$]+\.fillText\(/.test(js); // #888 как разкраска fillText — плохой знак
  const fallback = js.includes('"#888"'); // fallback у cssVar остаётся — это норма
  okInk = faintName && !dimAnywhere && !stubName;
  /* Дефолты физики в бандле — то же доказательство, что и краска имени: панель
     обязана открываться серверными значениями. Репulsion −2000 при серверных
     лимитах [−900, −20] означал, что окно показывает одно, а сервер считает
     другое; клиент же симулировал по показанному. */
  const physSane = js.includes("repulsion:-224") && js.includes("edgeLength:40") && !js.includes("repulsion:-2000");
  physNote = `дефолты физики в бандле: ${physSane ? "серверные (−224, ребро 40)" : "ДРУГИЕ (панель расходится с сервером)"}`;
  okPhys = physSane;
  inkNote = `имя через --ink-faint: ${faintName ? "да" : "НЕТ"}, --ink-dim в бандле: ${dimAnywhere ? "ЕСТЬ" : "нет"}, #888 краской имени: ${stubName ? "ЕСТЬ" : "нет"}, fallback #888 у cssVar: ${fallback ? "есть (норма)" : "нет"}`;
}
console.log(`краска имён: ${inkNote}`);
console.log(`физика: ${physNote}`);

// ── замер внутри окна ──────────────────────────────────────────────────────
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`).catch(() => null);
const page = browser?.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(`127.0.0.1:${PORT}`));
if (!page) fail("FAIL  окно пакета не найдено в CDP", `      лог: ${LOG}`);
page.setDefaultTimeout(60000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

// состояние карты должно быть дефолтным (halos/glow включены): настройки живут
// в localStorage и переживают прогоны окна — чистим и перезагружаемся
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => {
  location.hash = "#map";
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector(".graph-canvas", { state: "visible", timeout: 30000 });
await page.waitForSelector(".graph-regions", { state: "attached", timeout: 10000 });
// покой раскладки: 256 узла остывает ~9 с, здесь узлов меньше — берём с запасом
await page.waitForTimeout(9000);

const layer = await page.evaluate(() => {
  const r = document.querySelector(".graph-regions");
  const cc = document.querySelector(".graph-canvas");
  if (r === null || cc === null) return null;
  const rs = r.getBoundingClientRect();
  const cs = cc.getBoundingClientRect();
  const g = r.getContext("2d", { willReadFrequently: true });
  const d = g.getImageData(0, 0, r.width, r.height).data;
  let painted = 0;
  /* Подъём фона полем: если прозрачность надета один раз на слой, подъём
     обязан быть ОДИНАКОВЫМ везде — наложение двух территорий не имеет права
     делать темнее или светлее. Разброс медианы и максимума и есть проверка
     «одна альфа на слой», а не «альфа на сферу» (тогда в наложении было 19.5
     при медиане 12.4). */
  const lifts = [];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    painted += 1;
    const a = d[i + 3] / 255;
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    lifts.push(l * a + 14 * (1 - a) - 14);
  }
  lifts.sort((x, y) => x - y);
  const q = (f) => (lifts.length === 0 ? 0 : lifts[Math.min(lifts.length - 1, Math.floor(lifts.length * f))]);
  return {
    same: Math.abs(rs.width - cs.width) < 1.5 && Math.abs(rs.height - cs.height) < 1.5,
    buffer: r.width,
    css: Math.round(rs.width),
    bufferH: r.height,
    cssH: Math.round(rs.height),
    events: getComputedStyle(r).pointerEvents,
    painted,
    median: q(0.5),
    max: lifts.length === 0 ? 0 : lifts[lifts.length - 1],
    dpr: window.devicePixelRatio,
  };
});

const veilProbe = await page.evaluate(() => {
  const wrap = document.querySelector(".graph-wrap");
  const after = getComputedStyle(wrap, "::after");
  return {
    veil: /gradient/.test(after.backgroundImage || "") && after.content !== "none",
    bg: after.backgroundImage || "none",
  };
});

// territories+glow off — ровность фона меряется на голом холсте, как в flat-map
await page.click(".graph-gear");
await page.getByText("Территории сфер", { exact: true }).click();
await page.getByText("Свечение узлов", { exact: true }).click();
await page.waitForTimeout(1200);
const light = await page.evaluate(() => {
  const c = document.querySelector(".graph-canvas");
  const g = c.getContext("2d", { willReadFrequently: true });
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const lum = (x, y) => {
    const i = (c.width * y + x) << 2;
    return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  };
  // медиана окна 40×40: отдельные узлы и точки сетки её не сдвигают
  const med = (x0, y0) => {
    const v = [];
    for (let y = y0; y < y0 + 40; y += 2) for (let x = x0; x < x0 + 40; x += 2) v.push(lum(x, y));
    v.sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  /* Окно света обязано быть чистым: к свету имеют отношение фон и сетка, а
     лампы и подписи — нет. Вслепую выбранные окна два раза подряд давали
     «фон неровный» на одном и том же коде (разброс 2.00 и 5.00): в плотной
     раскладке в окно попадала лампа. Ищем рядом с номиналом окно без единого
     пикселя ярче 45; не нашли — проба краснеет об этом, а не меряет лампу. */
  const brightIn = (x0, y0) => {
    for (let y = y0; y < y0 + 40; y += 2) for (let x = x0; x < x0 + 40; x += 2) if (lum(x, y) > 45) return true;
    return false;
  };
  const clean = (x0, y0) => {
    for (let r = 0; r <= 200; r += 20) {
      for (let dx = -r; dx <= r; dx += 20) {
        for (let dy = -r; dy <= r; dy += 20) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const x = Math.max(0, Math.min(c.width - 40, x0 + dx));
          const y = Math.max(0, Math.min(c.height - 40, y0 + dy));
          if (!brightIn(x, y)) return med(x, y);
        }
      }
    }
    return null;
  };
  const pad = 24;
  return {
    tl: clean(pad, pad),
    tr: clean(c.width - pad - 40, pad),
    bl: clean(pad, c.height - pad - 40),
    br: clean(c.width - pad - 40, c.height - pad - 40),
    center: clean(Math.round(c.width / 2) - 20, Math.round(c.height / 2) - 20),
  };
});
await page.screenshot({ path: SHOT });

// ── вердикт ────────────────────────────────────────────────────────────────
const zones = Object.values(light);
const cleanFound = zones.every((v) => v !== null && Number.isFinite(v));
const nums = zones.filter((v) => v !== null && Number.isFinite(v));
const spread = nums.length === 0 ? 99 : Math.max(...nums) - Math.min(...nums);
const okLight = cleanFound && spread <= 0.5 && veilProbe.veil === false;
const okLayer =
  layer !== null &&
  layer.same &&
  /* разрешение слоя — половина холста (REGION_SCALE), геометрия — та же */
  Math.abs(layer.buffer - (layer.css * layer.dpr) / 2) <= 2 &&
  Math.abs(layer.bufferH - (layer.cssH * layer.dpr) / 2) <= 2 &&
  layer.events === "none";
/* пиксели считаются в бэкинг-сторе слоя: та же площадь — ¼ пикселей.
   Порог пересчитан (5000 ÷ 4), а не смягчён. */
const okPaint = layer !== null && layer.painted > 5000 / 4;
const okEvenLift = layer !== null && layer.max <= 16 && layer.max - layer.median <= 6;
const okErrors = errors.length === 0;

console.log(
  `фон (медианы окон 40×40, территорий и свечения выключены): углы ${["tl", "tr", "bl", "br"].map((k) => light[k].toFixed(1)).join(" / ")}, центр ${light.center.toFixed(1)}, разброс ${spread.toFixed(2)} (порог 0.5)`,
);
console.log(`вуаль ::after над .graph-wrap: ${veilProbe.veil ? "ЕСТЬ градиент" : "нет"} (${veilProbe.bg.slice(0, 60)})`);
console.log(
  `слой областей: подъём поля медиана ${layer?.median.toFixed(1)} max ${layer?.max.toFixed(1)} (порог max ≤16, разброс ≤6); ${layer === null ? "нет" : `покрытие ${layer.same ? "совпало" : "НЕ совпало"}, буфер ${layer.buffer}×${layer.bufferH}px при ${layer.css}×${layer.cssH} css (dpr ${layer.dpr}), события ${layer.events}, непустых пикселей ${layer.painted} (порог >1250 — это 5000 пикселей css при половинном разрешении слоя)`}`,
);
console.log(`кадр: ${SHOT}`);

const reasons = [
  okServe ? "" : "интерфейс не доказан как отданный из resources/ui",
  okInk ? "" : "краска имён областей в бандле пакета не --ink-faint",
  okLight ? "" : !cleanFound
    ? "чистого окна света не нашлось (везде лампы или подписи)"
    : veilProbe.veil
      ? "над картой висит вуаль ::after с градиентом"
      : `фон карты неровный (разброс ${spread.toFixed(2)} > 0.5)`,
  okLayer ? "" : "слой территорий не совпал с холстом / ловит указатель",
  okPaint ? "" : "слой территорий не рисует (непустых пикселей ≤ 5000)",
  okEvenLift ? "" : `поле темнеет/светлеет на наложении (медиана ${layer.median.toFixed(1)}, max ${layer.max.toFixed(1)})`,
  okPhys ? "" : "дефолты физики в бандле не серверные",
  okErrors ? "" : `ошибки страницы (${errors.length}): ${errors.join(" | ")}`,
].filter(Boolean);

if (reasons.length === 0) {
  console.log(
    `OK   flat-карта в собранном окне: фон ровный (разброс ${spread.toFixed(2)}, углы ${["tl", "tr", "bl", "br"].map((k) => light[k].toFixed(1)).join("/")}, центр ${light.center.toFixed(1)}), вуали нет, слой ${layer.buffer}px=${layer.css}css/событий нет/пикселей ${layer.painted}/подъём ${layer.median.toFixed(1)}-${layer.max.toFixed(1)}, имена из --ink-faint, интерфейс из resources/ui (${bundle}, sha совпал)`,
  );
  await browser.close();
  stop();
  process.exit(0);
} else {
  console.log(`FAIL flat-карта в собранном окне: ${reasons.join("; ")}`);
  await browser.close();
  stop();
  process.exit(1);
}

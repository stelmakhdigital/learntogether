// Дерево пути: линии должны попадать в узлы, а не «примерно рядом», и состояние
// шага обязано читаться текстом, а не цветом. Собирается свой урок с планом,
// где есть ромб (у шага два предка) и пролом в середине.
//   node ui-test/2026-12-10b/plan-tree.mjs
import { existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { openDb, migrate, freshSession, ensureLesson, appendEvent } from "../../packages/data/src/index.ts";
import { serve } from "./fixture.mjs";

const DB = ".tmp/plan-tree.db";
const PORT = 8812;
const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

for (const suffix of ["", "-wal", "-shm"]) if (existsSync(DB + suffix)) rmSync(DB + suffix);
const db = openDb(DB);
migrate(db, MIGRATIONS, DB);
const lesson = freshSession(db, "Дерево пути");
ensureLesson(db, lesson.id);

const nodes = [
  { id: "osnovy", title: "Что такое состояние", summary: "опора" },
  { id: "entropiya", title: "Энтропия как число состояний", summary: "первый шаг" },
  { id: "mikrosost", title: "Микросостояния и макросостояние", summary: "ромб: два предка" },
  { id: "toroplenie", title: "Разогрев тела", summary: "бытовая проверка" },
  { id: "smyvanie", title: "Необратимость и смешивание", summary: "пролом здесь" },
  { id: "teplota", title: "Температура как производная", summary: "цель урока" },
];
const edges = [
  ["osnovy", "entropiya"],
  ["osnovy", "mikrosost"],
  ["entropiya", "mikrosost"],
  ["mikrosost", "smyvanie"],
  ["toroplenie", "smyvanie"],
  ["toroplenie", "teplota"],
  ["smyvanie", "teplota"],
];
appendEvent(db, { sessionId: lesson.id, type: "plan", actor: "teacher", payload: { version: 1, nodes, edges } });
// что ученик действительно показал по каждому шагу
const shown = [
  ["osnovy", "correct"],
  ["entropiya", "correct"],
  ["mikrosost", "correct"],
  ["toroplenie", "incorrect"],
  ["smyvanie", "incorrect"],
];
shown.forEach(([node, verdict], i) => {
  appendEvent(db, {
    sessionId: lesson.id,
    type: "check",
    actor: "teacher",
    payload: { check_id: `chk_${node}`, prompt: `вопрос про шаг ${node}`, options: ["а", "б"], purpose: "understand", plan_node: node },
  });
  appendEvent(db, {
    sessionId: lesson.id,
    type: "verdict",
    actor: "server",
    payload: { check_id: `chk_${node}`, verdict, why: "разобрано", confidence: 60 + i },
  });
});
db.close();

const { stop } = await serve(DB, PORT);
const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const out = {};
for (const width of [1440, 768, 375]) {
  const p = await b.newPage({ viewport: { width, height: 900 } });
  await p.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
  await t(2000);
  await p.locator("[class*=queue]").getByText("Дерево пути", { exact: false }).first().click();
  await t(1600);
  out[`w${width}`] = await p.evaluate(() => {
    const block = document.querySelector(".plan-block");
    if (block === null) return { блок: false };
    const nodes = [...document.querySelectorAll(".plan-node")];
    const rect = (el) => el.getBoundingClientRect();
    const frame = document.querySelector(".plan-tree").getBoundingClientRect();
    const parse = (d) => {
      const n = d.match(/-?\d+(\.\d+)?/g).map(Number);
      return { from: [n[0], n[1]], to: [n[n.length - 2], n[n.length - 1]] };
    };
    const near = (a, b) => Math.abs(a - b) <= 1.5;
    let landing = true;
    for (const path of document.querySelectorAll(".plan-edge")) {
      const { from, to } = parse(path.getAttribute("d") ?? "");
      const touch = (pt) =>
        nodes.some((el) => {
          const r = rect(el);
          return near(pt[0], r.left - frame.left) || near(pt[0], r.right - frame.left) || near(pt[0], r.left - frame.left + r.width / 2)
            ? pt[1] >= r.top - frame.top - 1.5 && pt[1] <= r.bottom - frame.top + 1.5
            : false;
        });
      if (!touch(from) || !touch(to)) landing = false;
    }
    const overlap = [];
    for (let i = 0; i < nodes.length; i += 1)
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = rect(nodes[i]);
        const c = rect(nodes[j]);
        if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) overlap.push(`${i}/${j}`);
      }
    const sizes = [...block.querySelectorAll("*")].map((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    return {
      блок: true,
      узлов: nodes.length,
      линий: document.querySelectorAll(".plan-edge").length,
      линии_в_узлах: landing,
      наложений: overlap.length,
      порвано: document.querySelectorAll(".plan-edge-broken").length,
      состояний_текстом: nodes.every((el) => (el.querySelector(".plan-node-state")?.textContent ?? "").trim() !== ""),
      держу: document.querySelectorAll(".plan-node.p-held").length,
      пролом: document.querySelectorAll(".plan-node.p-miss").length,
      не_тронут: document.querySelectorAll(".plan-node.p-untouched").length,
      мин_шрифт: Math.min(...sizes),
      скролл_по_горизонтали: document.scrollingElement.scrollWidth > window.innerWidth + 1,
    };
  });
  // дерево смотрим целиком: лента прокручена к концу, и без этого кадра в
  // прогоне не было бы ничего, что меряется
  await p.evaluate(() => document.querySelector(".plan-block")?.scrollIntoView({ block: "center" }));
  await t(400);
  await p.screenshot({ path: `.tmp/plan-tree-${width}.png` });
  await p.locator(".plan-block").screenshot({ path: `.tmp/plan-tree-block-${width}.png` }).catch(() => {});
  await p.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));

const a11y = spawnSync(
  process.execPath,
  [
    "/home/arka/.pi/agent/git/github.com/stelmakhdigital/pi-extensions/skills/ui-review/scripts/a11y.mjs",
    `http://127.0.0.1:${PORT}/#/session`,
    "--widths", "1440",
    "--out", ".tmp/plan-tree-a11y",
  ],
  { encoding: "utf8" },
);
const a11yTail = (a11y.stdout ?? "").split("\n").filter((l) => /нарушен|violation|OK|FAIL/i.test(l)).slice(0, 4);
console.log("axe:", a11yTail.join(" | ") || "нет вывода");
stop();

const fail = [];
for (const [key, got] of Object.entries(out)) {
  const want = { блок: true, узлов: 6, линий: 7, линии_в_узлах: true, наложений: 0, держу: 3, пролом: 2, не_тронут: 1, состояний_текстом: true, скролл_по_горизонтали: false };
  for (const [k, v] of Object.entries(want)) if (got[k] !== v) fail.push(`${key} ${k}: ждали ${v}, получили ${got[k]}`);
  /* Порванных связей больше, чем проломных узлов: шаг, где понимание
     оборвалось, тянет за собой все свои продолжения (2 выхода у «разогрева»,
     1 у «смешивания»). */
  if (got.порвано !== 3) fail.push(`${key} порвано: ждали 3, получили ${got.порвано}`);
  if (got.мин_шрифт !== undefined && got.мин_шрифт < 12) fail.push(`${key} шрифт ${got.мин_шрифт}px < 12px`);
}
if (fail.length > 0) {
  console.log("FAIL\n " + fail.join("\n "));
  process.exit(1);
}
console.log("OK   дерево пути: 6 узлов, 7 связей в узлах, 3 держу / 2 пролома / 1 не тронут, текст состояний, без наложений");

// Граница понимания: пробы с вердиктами рисуют строку на каждый вопрос и
// пунктир там, где понимание обрывается. Проверка геометрии, а не цвета на
// глазок: линия обязана лежать между последним удержанным и первым проломом.
//   node ui-test/2026-12-10b/frontier.mjs
import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { openDb, migrate, freshSession, ensureLesson, appendEvent } from "../../packages/data/src/index.ts";
import { serve } from "./fixture.mjs";

const DB = ".tmp/frontier.db";
const PORT = 8811;
const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

for (const suffix of ["", "-wal", "-shm"]) if (existsSync(DB + suffix)) rmSync(DB + suffix);
const db = openDb(DB);
migrate(db, MIGRATIONS, DB);
const lesson = freshSession(db, "Граница понимания");
ensureLesson(db, lesson.id);
// правда урока: держит первый проб, спотыкается на втором, третий держит
appendEvent(db, { sessionId: lesson.id, type: "say", actor: "teacher", payload: { text: "Проверю, что уже держится." } });
appendEvent(db, { sessionId: lesson.id, type: "check", actor: "teacher", payload: { check_id: "chk_p1", prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], purpose: "probe", plan_node: "вне плана" } });
appendEvent(db, { sessionId: lesson.id, type: "verdict", actor: "server", payload: { check_id: "chk_p1", verdict: "correct", why: "сказал верно", confidence: 80 } });
appendEvent(db, { sessionId: lesson.id, type: "check", actor: "teacher", payload: { check_id: "chk_p2", prompt: "Растёт ли энтропия в закрытом ящике", options: ["да", "нет"], purpose: "probe", plan_node: "вне плана" } });
appendEvent(db, { sessionId: lesson.id, type: "verdict", actor: "server", payload: { check_id: "chk_p2", verdict: "incorrect", why: "ответил «нет»", confidence: 60 } });
appendEvent(db, { sessionId: lesson.id, type: "check", actor: "teacher", payload: { check_id: "chk_p3", prompt: "При чём тут число микросостояний", options: ["при всём", "ни при чём"], purpose: "probe", plan_node: "вне плана" } });
appendEvent(db, { sessionId: lesson.id, type: "verdict", actor: "server", payload: { check_id: "chk_p3", verdict: "correct", why: "связал", confidence: 70 } });
db.close();

const { stop } = await serve(DB, PORT);
const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await t(2200);
await p.locator("[class*=queue]").getByText("Граница понимания", { exact: false }).first().click();
await t(1800);

const got = await p.evaluate(() => {
  const rect = (el) => el.getBoundingClientRect();
  const rows = [...document.querySelectorAll(".frontier-row")];
  const line = document.querySelector(".frontier-line");
  const box = document.querySelector(".frontier");
  const sizes = box === null ? [] : [...box.querySelectorAll("*")].map((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  return {
    блок: box !== null,
    строк: rows.length,
    держит: document.querySelectorAll(".frontier-held").length,
    пролом: document.querySelectorAll(".frontier-miss").length,
    линий: document.querySelectorAll(".frontier-line").length,
    // граница обязана лежать между первым (удержан) и вторым (пролом)
    граница_между: line !== null && rows.length >= 2 ? rect(line).top > rect(rows[0]).top && rect(line).top < rect(rows[1]).bottom : null,
    ниже_первого: line !== null && rows.length >= 2 ? rect(line).top > rect(rows[0]).bottom - 1 : null,
    выше_второго: line !== null && rows.length >= 2 ? rect(line).top < rect(rows[1]).top + 1 : null,
    мин_шрифт: sizes.length === 0 ? null : Math.min(...sizes),
    лента_из_ли: [...document.querySelectorAll("ol.feed > *")].every((el) => el.tagName === "LI"),
    заголовок: document.querySelector(".frontier-title")?.textContent ?? null,
  };
});
await p.locator(".frontier").screenshot({ path: ".tmp/frontier-block.png" }).catch(() => {});
await p.screenshot({ path: ".tmp/frontier.png" });
console.log(JSON.stringify(got, null, 1));

const fail = [];
const want = { блок: true, строк: 3, держит: 2, пролом: 1, линий: 1, граница_между: true, ниже_первого: true, выше_второго: true, лента_из_ли: true };
for (const [key, value] of Object.entries(want)) if (got[key] !== value) fail.push(`${key}: ждали ${value}, получили ${got[key]}`);
if (got.мин_шрифт !== null && got.мин_шрифт < 12) fail.push(`шрифт ${got.мин_шрифт}px < 12px`);
if (got.заголовок === null || String(got.заголовок).trim() === "") fail.push("заголовок границы пустой");
await b.close();
stop();
if (fail.length > 0) {
  console.log("FAIL\n " + fail.join("\n "));
  process.exit(1);
}
console.log("OK   граница понимания: 3 проба, 2 держит, 1 пролом, пунктир между ними");

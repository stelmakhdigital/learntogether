import test from "node:test";
import assert from "node:assert/strict";
import { checkUrl, type Report } from "../src/lib/update.ts";

/* Самоотчёт вкладки. Опрос «а не вышла ли свежая сборка» идёт из каждого
   открытого окна, поэтому он же и приносит геометрию: по одной строке лога
   видно размер окна, ширину листа и жива ли кнопка ответа. Старая вкладка
   отправляет старый вид запроса — и это как раз то, что нужно увидеть. */

const report: Report = {
  win: "2340x927",
  doc: "927",
  top: "0",
  sheet: "940-1400-0",
  send: "162-2150-809-on",
  opts: "4b-0",
  hit: "option",
  clk: "0-0",
  look: "v2",
};

test("a poll without a report keeps the shape older tabs send", () => {
  assert.equal(checkUrl(1700, null), "index.html?check=1700");
});

test("a report travels as plain ASCII, readable in a server log", () => {
  const url = checkUrl(1700, report);
  assert.equal(
    url,
    "index.html?check=1700&v=1&win=2340x927&doc=927&top=0&sheet=940-1400-0&send=162-2150-809-on&opts=4b-0&hit=option&clk=0-0&look=v2",
  );
  assert.ok(!url.includes("%"), "без %xx: лог должен читаться глазами");
});

test("a missing answer button says so instead of pretending", () => {
  const url = checkUrl(1, { ...report, send: "none" });
  assert.ok(url.includes("&send=none"));
});

test("presses that reached the page are counted", () => {
  const url = checkUrl(1, { ...report, clk: "3-3" });
  assert.ok(url.includes("&clk=3-3"));
});

test("a stolen click names itself", () => {
  const url = checkUrl(1, { ...report, hit: "stolen" });
  assert.ok(url.includes("&hit=stolen"));
});

test("why the button is silent travels with it", () => {
  const url = checkUrl(1, { ...report, send: "149-2571-1233-off-no-pick", opts: "4p--1" });
  assert.ok(url.includes("&send=149-2571-1233-off-no-pick"));
  assert.ok(url.includes("&opts=4p--1"));
});

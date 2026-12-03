#!/usr/bin/env node
// Numbers for every sheet, not "looks fine": content width and insets, who scrolls,
// the lesson header row height and the topic size, and whether the height pill lands on
// anything. Token comes as argv[1]; the dev server must be up (scripts/dev-ui.sh).
const [token, base = "http://127.0.0.1:4200"] = process.argv.slice(2);
const { chromium } = await import("playwright");

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

const open = async (hash, sheet = true) => {
  await page.goto(`${base}/?token=${token}${hash}`, { waitUntil: "load" });
  if (sheet) await page.waitForSelector(".sheet", { timeout: 15000 });
  await page.waitForTimeout(800);
};

const metrics = () =>
  page.evaluate(() => {
    const body = document.querySelector(".sheet-body");
    const inner = body?.firstElementChild;
    const sheet = document.querySelector(".sheet");
    if (!body || !inner || !sheet) return null;
    const pad = getComputedStyle(body);
    const card = inner.getBoundingClientRect();
    const box = sheet.getBoundingClientRect();
    return {
      hash: location.hash,
      листСкролл: body.scrollHeight > body.clientHeight + 2,
      лист: `${body.scrollHeight}/${body.clientHeight}`,
      ширина: Math.round(card.width),
      отступы: `${Math.round(card.left - box.left)}/${Math.round(box.right - card.right)}`,
      падка: `${pad.paddingTop}→${pad.paddingBottom}`,
      скролл: inner.scrollHeight > inner.clientHeight + 2,
      содержимое: `${inner.scrollHeight}/${inner.clientHeight}`,
    };
  });

const out = {};
await open("#lessons");
out["#lessons"] = await metrics();

// the lesson is reached by opening a session: the list is a button, not a link, and it
// only answers while the drawer is open (that is the map view, not a sheet)
await open("", false);
await page.locator(".session-link").first().click();
await page.waitForTimeout(800);
out["урок"] = await metrics();
out["урок.шапка"] = await page.evaluate(() => {
  const head = document.querySelector(".lesson-head");
  const topic = document.querySelector(".lesson-topic");
  const pill = document.querySelector(".sheet-compact .sheet-head");
  const picker = document.querySelector(".lesson-head .model-picker");
  const hit = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  };
  const a = hit(pill);
  const b = hit(picker);
  const cross = a && b ? a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1] : false;
  const feed = document.querySelector(".feed");
  return {
    шапка: Math.round(head?.getBoundingClientRect().height ?? 0),
    тема: topic ? getComputedStyle(topic).fontSize : null,
    темаВидна: topic?.getBoundingClientRect().width > 40,
    пилюля: a,
    пересечение: cross,
    лентаСкролл: feed ? feed.scrollHeight > feed.clientHeight : null,
  };
});
await page.screenshot({ path: "concepts/shots/live-lesson-sheet.png" });

await open("#reviews");
out["#reviews"] = await metrics();
await open("#decks");
out["#decks"] = await metrics();
await open("#settings");
out["#settings"] = await metrics();

console.log(JSON.stringify(out, null, 1));
console.log("ошибки:", errors.length ? errors : "нет");
await browser.close();

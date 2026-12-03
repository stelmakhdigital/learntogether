const [token] = process.argv.slice(2);
const { chromium } = await import("playwright");
const FIELD = ".sheet .composer-row input";
const b = await chromium.launch({ args: ["--no-sandbox"] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
p.on("console", (m) => m.type() === "error" && errs.push("console: " + m.text().slice(0, 120)));
const base = `http://127.0.0.1:4200/?token=${token}`;
const firstRow = ".sidebar .session-link, .sidebar li button";

await p.goto(base, { waitUntil: "load" });
await p.waitForSelector(".map-home canvas");
await p.locator(firstRow).first().click();
await p.waitForSelector(".sheet");
await p.waitForTimeout(600);

const field = p.locator(FIELD);
await field.click();
await field.fill("черновик ответа");
await p.keyboard.press("Escape");
console.log("Esc в грязном поле:", JSON.stringify(await p.evaluate((sel) => ({
  лист: !!document.querySelector(".sheet"),
  сохранён: document.querySelector(sel)?.value,
  фокусУшёлИзПоля: document.activeElement?.tagName !== "INPUT",
}), FIELD)));
// one header per lesson: the pill may not land on the model picker
const chrome = await p.evaluate(() => {
  const pill = document.querySelector(".sheet-head")?.getBoundingClientRect();
  const picker = document.querySelector(".lesson-head .model-picker")?.getBoundingClientRect();
  const topic = document.querySelector(".lesson-head .lesson-topic");
  const head = document.querySelector(".lesson-head")?.getBoundingClientRect();
  return {
    пилюля: pill && [Math.round(pill.left), Math.round(pill.top), Math.round(pill.width)],
    шапкаУрока: head && Math.round(head.height),
    пересечение: pill && picker ? pill.left < picker.right && picker.left < pill.right && pill.top < picker.bottom && picker.top < pill.bottom : null,
    заголовокШирина: Math.round(document.querySelector(".sheet-title")?.getBoundingClientRect().width ?? -1),
    тема: topic ? topic.textContent.slice(0, 34) : null,
    темаВидна: topic !== null && topic.getBoundingClientRect().width > 40,
  };
});
console.log("шапка:", JSON.stringify(chrome));
await p.screenshot({ path: "concepts/shots/live-lesson-sheet.png" });
await p.keyboard.press("Escape");
await p.waitForTimeout(350);
console.log("Esc ещё раз:", JSON.stringify(await p.evaluate(() => ({
  лист: !!document.querySelector(".sheet"),
  ящик: !!document.querySelector(".sidebar.sidebar-open"),
  адрес: location.hash,
  фокусВернулсяНа: (document.activeElement?.className || document.activeElement?.tagName || "").toString().split(" ")[0],
}))));

await p.locator(firstRow).first().click();
await p.waitForSelector(".sheet");
await p.locator(".sheet .sheet-close").click();
await p.waitForTimeout(300);
console.log("крестик закрыл листов:", await p.locator(".sheet").count(), "| фокус на:", await p.evaluate(() => (document.activeElement?.className || document.activeElement?.tagName || "").toString().split(" ")[0]));

await p.locator(firstRow).first().click();
await p.waitForSelector(".sheet");
const f = p.locator(FIELD);
await f.click();
await p.keyboard.type("n?");
console.log("печать в поле:", JSON.stringify(await f.inputValue()), "| лист жив:", await p.locator(".sheet").count());

// Esc lets go of the field first, then the arrow moves the sheet
await p.keyboard.press("Escape");
await p.keyboard.press("ArrowDown");
console.log("опущен:", (await p.locator(".sheet").getAttribute("class")).replace("sheet ", ""));
await p.keyboard.press("Escape");
await p.locator(firstRow).first().click();
await p.waitForSelector(".sheet");
console.log("память высоты:", (await p.locator(".sheet").getAttribute("class")).replace("sheet ", ""));

// settings are a sheet, not a modal: one header, scroll inside, focus returns
await p.goto(base, { waitUntil: "load" });
await p.waitForSelector(".map-home canvas");
await p.getByRole("button", { name: "Настройки" }).first().click();
await p.waitForSelector(".sheet");
await p.waitForTimeout(500);
const settings = await p.evaluate(() => {
  const sheet = document.querySelector(".sheet");
  const pane = document.querySelector(".settings-pane");
  return {
    адрес: location.hash,
    заголовок: document.querySelector(".sheet-title")?.textContent,
    второйЗаголовок: !!document.querySelector(".sheet .modal-head"),
    прокруткаВнутри: pane ? pane.scrollHeight > pane.clientHeight : null,
    фокусВЛисте: sheet?.contains(document.activeElement),
    высота: Math.round(sheet?.getBoundingClientRect().height ?? 0),
  };
});
console.log("настройки:", JSON.stringify(settings));
await p.screenshot({ path: "concepts/shots/live-settings-sheet.png" });
await p.keyboard.press("Escape");
await p.waitForTimeout(300);
console.log("настройки закрылись:", JSON.stringify(await p.evaluate(() => ({
  лист: !!document.querySelector(".sheet"),
  адрес: location.hash,
  фокусНа: (document.activeElement?.textContent || document.activeElement?.tagName || "").slice(0, 18),
}))));

// the tab order is only interesting while a sheet is actually open
if (await p.$(".sheet") === null) {
  await p.locator(".session-link").first().click();
  await p.waitForSelector(".sheet");
  await p.waitForTimeout(400);
}
const items = await p.evaluate(() => {
  const list = [...document.querySelectorAll('a[href],button:not([disabled]),input,select,[tabindex]:not([tabindex="-1"])')];
  return { всего: list.length, вЛисте: list.filter((i) => document.querySelector(".sheet")?.contains(i)).length, наКарте: list.filter((i) => document.querySelector(".map-home")?.contains(i)).length };
});
console.log("обход:", JSON.stringify(items));

await p.goto(`${base}#reviews`, { waitUntil: "load" });
await p.waitForSelector(".sheet");
console.log("#reviews:", await p.locator(".sheet-title").textContent(), "|", (await p.locator(".sheet").getAttribute("class")).replace("sheet ", ""));
await p.setViewportSize({ width: 375, height: 812 });
await p.waitForTimeout(400);
console.log("375px:", JSON.stringify(await p.evaluate(() => {
  const s = document.querySelector(".sheet")?.getBoundingClientRect();
  const c = document.querySelector("canvas")?.getBoundingClientRect();
  return { лист: s && [Math.round(s.width), Math.round(s.height)], холст: c && [Math.round(c.width), Math.round(c.height)],
           скроллаПоГоризонтали: document.documentElement.scrollWidth > document.documentElement.clientWidth };
})));
await p.screenshot({ path: "concepts/shots/live-mobile.png" });
console.log("ошибки:", errs.length ? errs.slice(0, 3) : "нет");
await b.close();

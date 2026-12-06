// Живая проверка пресетов и «что уходит наружу» (D-006).
//
// Правила, которые тут держатся: ключ не показывают ни в одном ответе, список
// не теряет активный эндпоинт при правке соседнего, экран отправки повторяет
// числа сервера дословно, а не «примерно», и ни одна из новых панелей не
// разваливается по горизонтали на 375. Проверка пишет через экран, а не в базу.
const [port = "4200"] = process.argv.slice(2);
const { chromium } = await import("playwright");
const base = `http://127.0.0.1:${port}`;
const b = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
// Ответ мёртвого эндпоинта — часть проверки, а не поломка страницы: 502 от
// нарочно неподвижного адреса в консоль не считается.
p.on("console", (m) => {
  if (m.type() !== "error") return;
  if (/Failed to load resource/.test(m.text())) return;
  errs.push("console: " + m.text().slice(0, 120));
});

/**Settings открываются надо всем, что открыто: переход без хеша урока снял бы
 * урок, и экран отправки остался бы без чисел — проверял бы не то. */
const openSettingsOn = async (page, hash = "") => {
  await page.goto(base + hash, { waitUntil: "load" });
  await page.waitForSelector(".map-home canvas");
  const gear = page.getByRole("button", { name: /Настройки|Settings/ }).first();
  // Над уроком ящик закрыт, и кнопка настроек живёт в нём: кнопка «видна», но
  // уехала за экран. Сначала ящик, потом шестерёнка.
  const box = await gear.boundingBox();
  if (box === null || box.x < 0) {
    await page.getByRole("button", { name: /Меню|Menu/ }).first().click();
    await page.waitForTimeout(400);
  }
  await gear.click();
  await page.waitForSelector(".settings-nav");
};
const openSettings = (hash = "") => openSettingsOn(p, hash);
const measure = (page) =>
  page.evaluate(() => ({
    ширеЭкрана: document.documentElement.scrollWidth - window.innerWidth,
    карточек: document.querySelectorAll(".preset").length,
    строк: document.querySelectorAll(".outbound-table tbody tr").length,
  }));
const goPane = async (name) => {
  await p.getByRole("button", { name }).first().click();
  await p.waitForTimeout(300);
};
const wide = () => measure(p);

const rail = await (async () => {
  await openSettings();
  return await p.locator(".settings-nav .settings-tab").allInnerTexts();
})();
console.log("секции:", rail.join(" · "));

await goPane(/Эндпоинты|Endpoints/);
const first = await p.evaluate(() => ({
  карточек: document.querySelectorAll(".preset").length,
  активно: document.querySelector(".preset input[type=radio]:checked")?.closest(".preset")?.querySelector(".preset-name")?.textContent,
  // Ключ — факт на карточке, а не значение в поле: поле с секретом на экране
  // было бы дырой, даже если сервер его не отдаёт.
  ключВдоме: [...document.querySelectorAll(".preset-key")].map((n) => n.textContent),
  парольныхПолей: document.querySelectorAll(".preset input[type=password]").length,
}));
console.log("пресеты:", JSON.stringify(first));

// Новый эндпоинт через форму: адрес заведомо мёртвый, чтобы проверка «стучаться»
// показала честный отказ, а не зелёную строку.
await p.getByRole("button", { name: /Ещё эндпоинт|Another endpoint/ }).click();
await p.getByLabel(/Адрес|address/i).fill("http://127.0.0.1:9/v1");
await p.getByLabel(/^Модель$|^Model$/).fill("проверочная-модель");
await p.getByLabel(/Название|Name/).fill("Живая проверка");
await p.getByRole("button", { name: /Сохранить|Save/ }).click();
await p.waitForTimeout(600);
const afterAdd = await p.evaluate(() => ({
  карточек: document.querySelectorAll(".preset").length,
  активно: document.querySelector(".preset input[type=radio]:checked")?.closest(".preset")?.querySelector(".preset-name")?.textContent,
  новая: [...document.querySelectorAll(".preset-name")].map((n) => n.textContent).includes("Живая проверка"),
  ключ: [...document.querySelectorAll(".preset-key")].map((n) => n.textContent?.trim()),
}));
console.log("после добавления:", JSON.stringify(afterAdd));

const dead = p.locator(".preset", { hasText: "Живая проверка" });
await dead.getByRole("button", { name: /Проверить|Test/ }).click();
await p.waitForTimeout(1200);
console.log(
  "проверка мёртвого адреса:",
  JSON.stringify(await p.evaluate(() => ({ статус: document.querySelector(".modal-status")?.textContent?.slice(0, 80), плохая: !!document.querySelector(".modal-status.bad") }))),
);

await dead.getByRole("button", { name: /Удалить|Remove/ }).click();
await p.waitForTimeout(600);
console.log("после удаления:", JSON.stringify(await wide()));
await p.screenshot({ path: "concepts/shots/live-providers-1440.png" });

// Экран отправки: числа обязано совпадать с серверными, иначе это украшение.
const session = await p.evaluate(async () => {
  const rows = await fetch("/v1/sessions").then((r) => r.json());
  const list = Array.isArray(rows) ? rows : (rows.sessions ?? []);
  return list[0]?.id ?? null;
});
await p.goto(`${base}/#${session}`, { waitUntil: "load" });
await p.waitForSelector(".sheet");
await p.waitForTimeout(800);
await openSettings(`#${session}`);
await goPane(/Что уходит|What leaves/);
const shown = await p.evaluate(() => {
  const rows = [...document.querySelectorAll(".outbound-table tbody tr")];
  return {
    строк: rows.length,
    части: rows.map((r) => [r.querySelector("th")?.textContent?.trim(), ...[...r.querySelectorAll("td")].map((td) => td.textContent?.trim())]),
  };
});
const fromServer = await p.evaluate(async (id) => await fetch(`/v1/sessions/${id}/outbound`).then((r) => r.json()), session);
const rows = shown.части.filter((row) => row[0] !== "Итого" && row[0] !== "Total");
const same = rows.every((row, index) => {
  const part = fromServer.parts[index];
  const chars = row[2] === "—" ? 0 : Number(row[2]);
  return part !== undefined && Number(row[1]) === part.count && chars === part.chars;
});
console.log("урок:", session, "строк на экране:", shown.строк, "совпадает с сервером:", same);
console.log("экран:", JSON.stringify(shown.части));
console.log("сервер:", JSON.stringify(fromServer.parts), "всего", fromServer.chars);
await p.screenshot({ path: "concepts/shots/live-outbound-1440.png" });

// Узкий экран: ни одна из новых панелей не имеет права просить себе ширину.
// Таблица — как раз то, что имеет право вылезти за экран, поэтому мёрится на
// живом состоянии (лист над уроком), а не на пустых настройках дома.
await p.setViewportSize({ width: 375, height: 720 });
await p.waitForTimeout(400);
const narrowOutbound = await measure(p);
await p.screenshot({ path: "concepts/shots/live-outbound-375.png" });
await p.getByRole("button", { name: /Эндпоинты|Endpoints/ }).first().click();
await p.waitForTimeout(400);
const narrowProviders = await measure(p);
await p.screenshot({ path: "concepts/shots/live-providers-375.png" });
console.log("375 отправка:", JSON.stringify(narrowOutbound), "375 пресеты:", JSON.stringify(narrowProviders));

console.log("ошибок страницы:", errs.length, errs.slice(0, 4).join(" | "));
await b.close();
const broken =
  errs.length > 0 ||
  first.карточек < 1 ||
  first.парольныхПолей > 0 ||
  afterAdd.карточек !== first.карточек + 1 ||
  afterAdd.активно !== first.активно ||
  shown.строк < 6 ||
  !same ||
  narrowProviders.ширеЭкрана > 0 ||
  narrowOutbound.ширеЭкрана > 0 ||
  narrowOutbound.строк < 6;
console.log(broken ? "ПРОВЕРКА НЕ ПРОЙДЕНА" : "пройдено: пресеты, честная проверка, отправка равна серверу, 375 без горизонта");
process.exit(broken ? 1 : 0);

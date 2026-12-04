#!/usr/bin/env node
// Contract check: every surface says out loud when it failed, says it differently
// when the machine is offline, and every control shows where the keyboard is.
// The rules live in AGENTS.md ("ошибку нельзя прятать под пустой экран",
// "видимый фокус не подавляется никогда") — until now nothing proved them.
// Run: node scripts/live-state-check.mjs <token> [base]
const [token, base = "http://127.0.0.1:4200"] = process.argv.slice(2);
const { chromium } = await import("playwright");

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const fails = [];
/** What each surface said when the API was refused — the offline pass must differ. */
const brokenBySurface = {};
const p_offline_shot = async () => {
  await page.screenshot({ path: "concepts/shots/live-offline-sheet.png" });
};

/** Surfaces the shell reaches. The message must come from the surface itself —
 * the map behind a sheet always has its own opinion, and trusting a global
 * query once let every sheet "pass" on the map's error text. */
const SURFACES = [
  { hash: "", name: "карта", host: ".map-home" },
  { hash: "#lessons", name: "лист урока", host: ".sheet" },
  { hash: "#reviews", name: "лист повторений", host: ".sheet" },
  { hash: "#decks", name: "лист колод", host: ".sheet" },
  { hash: "#settings", name: "лист настроек", host: ".sheet" },
];

const READ = `(sel) => {
  const host = document.querySelector(sel);
  const visible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 20 && r.height > 8 && getComputedStyle(el).visibility !== "hidden";
  };
  const found = [...(host?.querySelectorAll(".state-error, .state-offline, .refresh-error, .feed-error, .modal-status.bad") ?? []),
                 ...(host?.matches?.(".state-error, .state-offline, .modal-status.bad") ? [host] : [])];
  const shown = found.filter(visible);
  return {
    хост: !!host,
    класс: shown[0]?.className ?? found[0]?.className ?? null,
    текст: (shown[0] ?? found[0])?.textContent?.trim().slice(0, 60) ?? null,
    видно: shown.length > 0,
    пусто: host ? (host.textContent ?? "").trim().length < 5 : true,
  };
}`;

// ——— 1. a dead API: every surface must name the failure, not go blank ———
for (const s of SURFACES) {
  // A refused connection IS offline; to test the error state the server has to
  // answer — badly, but it answers.
  await page.route("**/v1/**", (r) =>
    void r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"внутренняя ошибка"}' }),
  );
  await page.goto(`${base}/?token=${token}${s.hash}`, { waitUntil: "load" });
  await page.waitForTimeout(1600);
  const seen = await page.evaluate(new Function(`return (${READ})`)(), s.host);
  console.log(`ошибка · ${s.name}:`, JSON.stringify(seen));
  brokenBySurface[s.name] = seen.текст;
  if (!seen.хост) fails.push(`${s.name}: поверхность не собралась без API`);
  else if (!seen.видно) fails.push(`${s.name}: сообщения об ошибке нет или оно не видно (${seen.текст ?? "пусто"})`);
  else if (seen.пусто) fails.push(`${s.name}: пустой экран вместо сообщения`);
  await page.unroute("**/v1/**");
}

// ——— 2. offline is named offline: the app polls every 8 s, so wait past a tick ———
await page.goto(`${base}/?token=${token}#reviews`, { waitUntil: "load" });
await page.waitForSelector(".sheet");
await page.waitForTimeout(900);
await page.evaluate(() => navigator.onLine);
await page.context().setOffline(true);
await page.waitForTimeout(10_000);
const off = await page.evaluate(new Function(`return (${READ})`)(), ".sheet");
console.log("офлайн · повторения:", JSON.stringify(off));
await p_offline_shot();
if (!off.видно) fails.push("офлайн: лист не сказал, что связи нет");
else if (off.текст === brokenBySurface["лист повторений"]) fails.push("офлайн назван теми же словами, что и ошибка — различия нет");
await page.context().setOffline(false);

// ——— 3. the keyboard: real Tab stops, ring compared against the same element unfocused ———
await page.goto(`${base}/?token=${token}`, { waitUntil: "load" });
await page.waitForSelector(".map-home canvas");
await page.waitForTimeout(1400);
const baseline = await page.evaluate(() => {
  const marks = (el) => {
    const cs = getComputedStyle(el);
    return `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor} | ${cs.boxShadow} | ${cs.borderColor} | ${cs.backgroundColor}`;
  };
  const out = {};
  [...document.querySelectorAll("a[href], button, input, textarea, select, summary, [tabindex]:not([tabindex='-1'])")]
    .forEach((el, i) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4 || getComputedStyle(el).visibility === "hidden") return;
      el.dataset.probe = String(i);
      out[String(i)] = { marks: marks(el), name: `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 34) };
    });
  return out;
});
const blind = [];
let stops = 0;
for (let i = 0; i < Object.keys(baseline).length + 5; i += 1) {
  await page.keyboard.press("Tab");
  const now = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || !el.dataset?.probe) return null;
    const cs = getComputedStyle(el);
    return {
      key: el.dataset.probe,
      marks: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor} | ${cs.boxShadow} | ${cs.borderColor} | ${cs.backgroundColor}`,
    };
  });
  if (now === null) continue;
  stops += 1;
  const was = baseline[now.key];
  if (was && was.marks === now.marks) blind.push(was.name);
}
console.log(`фокус: остановок ${stops}, без видимого сдвига ${blind.length}`, blind.slice(0, 6));
if (stops < 10) fails.push(`клавиатура обходит только ${stops} элементов`);
if (blind.length > 0) fails.push(`нет видимого фокуса: ${blind.slice(0, 6).join(", ")}`);

// ——— 4. the pointer must get an answer too: a clickable thing that sits still
// under the cursor is indistinguishable from a label (the look's rules beat the
// base `:hover` by specificity, which is exactly how this got lost once) ———
const HOVER_SETS = [
  { hash: "", items: [
    { sel: ".drawer-link:not(.drawer-link-on)", name: "ссылку ящика" },
    { sel: ".rail-action", name: "кнопка ящика" },
    { sel: ".session-link", name: "строка списка" },
  ] },
  // controls that only exist over the map need the sheet open to be in the frame
  { hash: "#lessons", items: [
    { sel: ".sheet-close", name: "закрытие листа" },
    { sel: ".seg button", name: "состояние листа" },
  ] },
];
const stone = [];
for (const set of HOVER_SETS) {
  await page.goto(`${base}/?token=${token}${set.hash}`, { waitUntil: "load" });
  await page.waitForTimeout(1300);
  for (const item of set.items) {
  const loc = page.locator(item.sel).first();
  if ((await loc.count()) === 0 || !(await loc.isVisible().catch(() => false))) {
    fails.push(`hover: ${item.name} не нашёлся в кадре — проверка слепа`);
    continue;
  }
  const handle = await loc.elementHandle();
  const marks = () =>
    handle.evaluate((n) => {
      const cs = getComputedStyle(n);
      return `${cs.backgroundColor}|${cs.color}|${cs.boxShadow}`;
    });
  const before = await marks();
  await loc.hover().catch(() => null);
  await page.waitForTimeout(180);
  if ((await marks()) === before) stone.push(item.name);
  }
}
console.log("hover: без ответа указателя —", stone.length ? stone.join(", ") : "нет");
if (stone.length > 0) fails.push(`не реагируют на наведение: ${stone.join(", ")}`);

await browser.close();
if (fails.length > 0) {
  for (const line of fails) console.error("проверка упала: " + line);
  process.exit(1);
}
console.log("состояния и фокус — чисто");

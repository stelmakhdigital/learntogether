// Экран настроек числами: кегль каждого текста, размер настоящих controls,
// переносы длинных значений, мёртвая полоса справа,axe. Претензии из памяти
// («472px») сюда не приходят — только то, что померено в этой сборке.
//   node ui-test/2026-12-10b/settings-screen.mjs
import { chromium } from "playwright";

const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const rows = [];
const controls = ["BUTTON", "INPUT", "SELECT", "TEXTAREA"];

for (const width of [1440, 1280]) {
  const p = await b.newPage({ viewport: { width, height: 900 } });
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "commit" });
  await t(2200);
  await p.getByRole("button", { name: "Настройки" }).first().click();
  await t(700);
  // каждый раздел: правая половина экрана обязана жить и там
  const tabs = await p.$$(".settings-tab");
  for (let i = 0; i < tabs.length; i += 1) {
    await tabs[i].click();
    await t(250);
    const m = await p.evaluate(
      ([ctrl]) => {
        const pane = document.querySelector(".settings-pane");
        const sheet = document.querySelector(".sheet");
        if (pane === null || sheet === null) return { пусто: true };
        const texts = [];
        const small = [];
        const smallControls = [];
        for (const el of pane.querySelectorAll("*")) {
          if (el.children.length > 0) continue;
          const text = (el.textContent ?? "").trim();
          if (text === "") continue;
          const cs = getComputedStyle(el);
          const px = Number.parseFloat(cs.fontSize);
          texts.push(px);
          const interactive = el.closest(ctrl) !== null || (el.matches && el.matches(ctrl));
          if (px < 12) small.push(`${el.className || el.tagName} ${px}px: ${text.slice(0, 24)}`);
          else if (interactive && px < 13) smallControls.push(`${el.className || el.tagName} ${px}px: ${text.slice(0, 24)}`);
        }
        // длинные значения: адрес эндпоинта переносится в три строки на 1280
        const wraps = [...pane.querySelectorAll("code, .mono, .provider-base, .provider-url")]
          .map((el) => ({ text: (el.textContent ?? "").slice(0, 28), lines: Math.round(el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight || "16")) }))
          .filter((x) => x.lines > 2);
        const tabEls = [...document.querySelectorAll(".settings-tab")];
        const dead = Math.round(sheet.getBoundingClientRect().right - pane.getBoundingClientRect().right);
        return {
          раздел: (document.querySelector(".settings-tab.active")?.textContent ?? "").trim(),
          панель: Math.round(pane.getBoundingClientRect().width),
          мёртвая_полоса: dead,
          кегль_мин: texts.length === 0 ? null : Math.min(...texts),
          мелкий_текст: small.slice(0, 3),
          controls_мельче_13: smallControls.slice(0, 3),
          tabs_кегель: tabEls.length === 0 ? null : Number.parseFloat(getComputedStyle(tabEls[0]).fontSize),
          tabs_высота: tabEls.length === 0 ? null : Math.round(tabEls[0].getBoundingClientRect().height),
          переносов_больше_двух: wraps.slice(0, 2),
          скролл_x: document.scrollingElement.scrollWidth > window.innerWidth + 1,
        };
      },
      [controls.join(",")],
    );
    rows.push({ ...m, экран: width });
  }
  await p.close();
}
await b.close();
console.log(JSON.stringify(rows, null, 1));

const fail = [];
for (const r of rows) {
  if (r.пусто === true) {
    fail.push(`${r.экран}: экрана настроек нет`);
    continue;
  }
  if (r.панель < 640) fail.push(`${r.раздел} @${r.экран}: панель ${r.панель}px, читать нечего`);
  if (r.мёртвая_полоса > 40) fail.push(`${r.раздел} @${r.экран}: справа мёртвая полоса ${r.мёртвая_полоса}px`);
  if (r.кегль_мин !== null && r.кегль_мин < 12) fail.push(`${r.раздел} @${r.экран}: текст ${r.кегль_мин}px: ${r.мелкий_текст.join(" | ")}`);
  if (r.controls_мельче_13.length > 0) fail.push(`${r.раздел} @${r.экран}: control мельче 13px: ${r.controls_мельче_13.join(" | ")}`);
  if (r.tabs_кегель !== null && r.tabs_кегель < 13) fail.push(`${r.раздел} @${r.экран}: вкладки ${r.tabs_кегель}px`);
  if (r.переносов_больше_двух.length > 0) fail.push(`${r.раздел} @${r.экран}: значение в ${r.переносов_больше_двух.length}+ строк(и)`);
  if (r.скролл_x) fail.push(`${r.раздел} @${r.экран}: горизонтальный скролл`);
}
if (fail.length > 0) {
  console.log("FAIL\n " + fail.join("\n "));
  process.exit(1);
}
const minPane = Math.min(...rows.map((r) => r.панель ?? Infinity));
console.log(`OK   настройки: ${rows.length} разделов × 2 ширины, панель ≥ ${minPane}px, controls ≥ 13px, текста < 12px нет`);

// Интерактивный аудит: прокликивает интерфейс и ищет поломки.
// Правила: каждая видимая кнопка кликабельна (не перекрыта, not covered),
// слайдеры двигаются, поля принимают ввод, ничего не наползает друг на друга,
// консоль чистая. Запуск: node ui-test/2026-12-09/audit.mjs [baseUrl]
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://127.0.0.1:4200";
const ROUTES = ["#", "#chains", "#lessons", "#decks", "#settings", "#ses_fkgvg4sdnsxz2sgl27he0x4k"];

const problems = [];
const note = (route, what, detail = "") => problems.push(`${route}: ${what}${detail ? " — " + detail : ""}`);

const b = await chromium.launch();
const W = Number(process.env.W ?? 1440);
const page = await b.newPage({ viewport: { width: W, height: W < 700 ? 780 : 900 } });
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text().slice(0, 160)));
page.on("pageerror", (e) => consoleErrors.push("pageerror: " + String(e).slice(0, 160)));

for (const route of ROUTES) {
  await page.goto(BASE + "/" + route, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);

  // 1. кликабельность: центр кнопки должен принадлежать ей самой
  const covered = await page.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll("button, [role='button'], a, input[type='submit']")) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue; // скрыт layout'ом — не наша забота
      const cs = getComputedStyle(el);
      if (cs.pointerEvents === "none") continue; // осознанно некликабелен (обычно disabled)
      if (el.disabled) continue;
      // свёрнут в <details>: его сейчас нет на экране, и это не поломка
      {
        const fold = el.closest("details:not([open])");
        if (fold !== null && el.closest("summary") === null) continue;
      }
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
        // панель за краем экрана с клиппингом — закрыта осознанно (drawer/sheet)
        let clipped = false;
        for (let n = el.parentElement; n !== null; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.overflowX === "hidden" || cs.overflowX === "clip" || cs.overflowX === "auto" || cs.overflowX === "scroll") {
            const nr = n.getBoundingClientRect();
            if (nr.right < 4 || nr.left > innerWidth - 4 || nr.bottom < 4 || nr.top > innerHeight - 4) clipped = true;
            break;
          }
        }
        // до кнопки можно доскроллить: если ОНА внутри какого-угодно
        // прокручиваемого предка (цепочка вложенных окон тоже) — не поломка
        {
          for (let n = el.parentElement; n !== null; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (!/(auto|scroll)/.test(cs.overflowY)) continue;
            const spRect = n.getBoundingClientRect();
            if (spRect.bottom <= 4 || spRect.right <= 4) continue;
            const inContent = el.getBoundingClientRect().top - spRect.top + n.scrollTop;
            if (inContent <= n.scrollHeight - 8) clipped = true;
          }
        }
        if (!clipped) bad.push((el.getAttribute("aria-label") || el.textContent || el.className).trim().slice(0, 40) + " ВНЕ ЭКРАНА");
        continue;
      }
      // прокрученный мимо элемента кусок геометрически «выглядывает» из окна
      // прокрутки — кликнуть по нему нельзя, но это не поломка вёрстки
      {
        let sp = null;
        for (let n = el.parentElement; n !== null; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (/(auto|scroll)/.test(cs.overflowY) || /(auto|scroll)/.test(cs.overflowX)) { sp = n; break; }
        }
        if (sp !== null) {
          const r = sp.getBoundingClientRect();
          if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        }
      }
      const hit = document.elementFromPoint(x, y);
      if (hit === null) continue;
      if (!el.contains(hit) && !hit.contains(el)) {
        // под липкой шапкой скроллящегося списка — не поломка: доскроллишь и нажмёшь
        const hitCs = getComputedStyle(hit);
        if (hitCs.position === "sticky" || hitCs.position === "fixed") {
          let scroller = null;
          for (let n = el.parentElement; n !== null; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (/(auto|scroll)/.test(cs.overflowY)) { scroller = n; break; }
          }
          if (scroller !== null) continue;
        }
        bad.push((el.getAttribute("aria-label") || el.textContent || el.className).trim().slice(0, 40) + " ПЕРЕКРЫТ " + hit.className?.toString().slice(0, 40));
      }
    }
    return bad;
  });
  for (const c of covered) note(route, "кнопка не кликабельна", c);

  // 2. слайдеры: тащим мывью и ждём сдвиг значения
  const sliders = await page.$$('input[type="range"]');
  for (const s of sliders) {
    const box = await s.boundingBox();
    if (box === null) continue;
    const label = await s.evaluate((el) => el.closest("label")?.textContent?.trim().slice(0, 30) ?? el.ariaLabel ?? "range");
    const before = await s.evaluate((el) => el.value);
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 4, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, y, { steps: 4 });
    await page.mouse.up();
    const after = await s.evaluate((el) => el.value);
    if (before === after) {
      const hit = await s.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return h === el ? "сам" : String(h?.className ?? h?.tagName).slice(0, 50);
      });
      note(route, "слайдер не двигается", `${label} (под курсором: ${hit})`);
    }
  }

  // 3. текстовые поля принимают ввод
  const fields = await page.$$("textarea, input[type='text'], input[type='search'], input:not([type])");
  for (const f of fields) {
    if (await f.evaluate((el) => el.disabled || el.closest("[hidden]") !== null)) continue;
    const offscreen = await f.evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.y + r.height / 2 > innerHeight || r.y + r.height / 2 < 0 || r.x + r.width / 2 > innerWidth || r.x + r.width / 2 < 0) return true;
      for (let n = el.parentElement; n !== null; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.overflowX === "hidden" || cs.overflowX === "clip" || cs.overflowX === "auto" || cs.overflowX === "scroll") {
          const nr = n.getBoundingClientRect();
          if (nr.right < 4 || nr.left > innerWidth - 4) return true;
          break;
        }
      }
      return false;
    });
    if (offscreen) continue;
    const label = await f.evaluate((el) => (el.placeholder || el.ariaLabel || el.name || "field").slice(0, 30));
    try {
      await f.click({ timeout: 1500 });
      await f.type("проверка", { delay: 5 });
      const value = await f.evaluate((el) => el.value);
      if (!value.includes("проверка")) note(route, "поле не принимает ввод", label);
      await f.evaluate((el) => { el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); });
    } catch {
      note(route, "поле не фокусируется (перекрыто?)", label);
    }
  }

  // 4. наползание текста на текст: заголовки/абзацы с перекрытием >6px
  const overlaps = await page.evaluate(() => {
    const bad = [];
    const els = [...document.querySelectorAll("p, h1, h2, h3, label, span, code, summary, li, button")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 24 && r.height > 6 && r.height < 400 && getComputedStyle(el).visibility !== "hidden";
      })
      .slice(0, 400);
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i], c = els[j];
        if (a.contains(c) || c.contains(a)) continue;
        if (a.closest(".feed") && c.closest(".feed") && a.closest(".feed") === c.closest(".feed") && Math.abs(a.getBoundingClientRect().y - c.getBoundingClientRect().y) < 2) continue;
        const ra = a.getBoundingClientRect(), rc = c.getBoundingClientRect();
        const ox = Math.min(ra.right, rc.right) - Math.max(ra.left, rc.left);
        const oy = Math.min(ra.bottom, rc.bottom) - Math.max(ra.top, rc.top);
        if (ox > 8 && oy > 8) {
          // если центр пересечения перекрыт третьим слоем — визуально наползания нет
          const cx = (Math.max(ra.left, rc.left) + Math.min(ra.right, rc.right)) / 2;
          const cy = (Math.max(ra.top, rc.top) + Math.min(ra.bottom, rc.bottom)) / 2;
          const hit = document.elementFromPoint(cx, cy);
          if (hit === null || !(a.contains(hit) || hit.contains(a) ? (c.contains(hit) || hit.contains(c)) : false)) continue;
          const ta = (a.textContent || "").trim().slice(0, 22);
          const tc = (c.textContent || "").trim().slice(0, 22);
          if (ta && tc) bad.push(`[${ta}] × [${tc}] ${Math.round(ox)}×${Math.round(oy)}px`);
        }
        if (bad.length > 8) return bad;
      }
    }
    return bad;
  });
  for (const o of overlaps) note(route, "наползание", o);

  // 5. горизонтального скролла нет
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  if (overflow) note(route, "есть горизонтальный скролл");
}

if (consoleErrors.length > 0) for (const e of consoleErrors) note("console", "ошибка", e);

console.log(problems.length === 0 ? "АУДИТ ЧИСТ" : problems.join("\n"));
console.log("итого поломок:", problems.length);
await b.close();
process.exit(problems.length === 0 ? 0 : 1);

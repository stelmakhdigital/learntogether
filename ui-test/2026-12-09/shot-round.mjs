// Кадры раунда по фиксированному shot list + гистограмма размеров иконок.
import { chromium } from "playwright";
const B = "http://127.0.0.1:8789";
const OUT = process.argv[2] ?? "polish/2026-12-10-learntogether/rounds/01";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });

async function open(route, ms = 1300) { await p.goto(B + "/" + route, { waitUntil: "networkidle" }); await p.waitForTimeout(ms); }

await open("#"); await p.screenshot({ path: `${OUT}/01-home.png` });
await open("#ses_fkgvg4sdnsxz2sgl27he0x4k"); await p.screenshot({ path: `${OUT}/02-lesson.png` });
await open("#ses_scjn3a2e3d9sch5sgaak1vg3"); await p.waitForTimeout(600); await p.screenshot({ path: `${OUT}/03-practice.png` });
await open("#chains"); await p.screenshot({ path: `${OUT}/04-chains.png` });
await open("#reviews"); await p.click(".review-card .btn-primary, .queue .btn-primary, button:has-text('Начать')").catch(() => {}); await p.waitForTimeout(500); await p.screenshot({ path: `${OUT}/05-reviews.png` });

const hist = await p.evaluate(() => {
  const sizes = {};
  for (const el of document.querySelectorAll("svg, i.icon, span.icon")) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.width > 40) continue;
    const k = `${Math.round(r.width)}×${Math.round(r.height)}`;
    const cls = (typeof el.className === "string" ? el.className : el.className?.baseVal || "") + " " + (el.closest("button,.nav-row,.brand,kbd,.field") ? "inctl" : "stand");
    sizes[k + " " + cls] = (sizes[k + " " + cls] || 0) + 1;
  }
  return sizes;
});

// плита поиска: набрать — дождаться результатов — снять при открытой плите
await open("#");
await p.click(".capsule-search");
await p.keyboard.type("про", { delay: 45 });
await p.waitForSelector(".capsule-results", { timeout: 4000 }).catch(() => {});
await p.waitForTimeout(400);
await p.screenshot({ path: `${OUT}/07-search-plate.png` });

const m = await b.newPage({ viewport: { width: 375, height: 780 } });
await m.goto(B + "/#", { waitUntil: "networkidle" }); await m.waitForTimeout(1300);
await m.screenshot({ path: `${OUT}/06-mobile-home.png` });
await m.goto(B + "/#chains", { waitUntil: "networkidle" }); await m.waitForTimeout(1200);
await m.click(".chains-row").catch(() => {});
await m.waitForTimeout(900);
await m.screenshot({ path: `${OUT}/08-chains-open-mobile.png` });

// 09: hint-слой — навести на контрол шторки, плитка подсказки в кадре
await open("#chains");
await p.click(".chains-row:nth-child(2) .chains-pick input").catch(() => {});
await p.waitForTimeout(250);
await p.hover(".chains-row:nth-child(2) .chains-pick");
await p.waitForTimeout(350);
await p.screenshot({ path: `${OUT}/09-hint-hover.png` });

// 10: пустые повторения — сдать карточку, снять plate
await open("#reviews");
await p.waitForSelector(".review-card textarea", { timeout: 8000 }).catch(() => {});
await p.fill(".review-card textarea", "антиградиент ведёт к локальному минимуму").catch(() => {});
await p.click(".review-card .btn-primary").catch(() => {});
await p.waitForTimeout(9000);
await p.screenshot({ path: `${OUT}/10-reviews-empty.png` });

// 13: hover-доказательства — строка таблицы и чип композера под курсором
await open("#chains");
await p.hover(".chains-row:nth-child(3)");
await p.waitForTimeout(300);
await p.screenshot({ path: `${OUT}/13-hover-row.png` });
await open("#");
await p.hover(".mode-chip");
await p.waitForTimeout(300);
await p.screenshot({ path: `${OUT}/13b-hover-chip.png`, clip: { x: 380, y: 700, width: 700, height: 200 } });

// 11/12: SERIES движения — шторка в моменте появления и лента в моменте входа
await open("#");
await p.click(".map-chains");
await p.waitForTimeout(110);
await p.screenshot({ path: `${OUT}/11-motion-sheet.png` });
await open("#ses_scjn3a2e3d9sch5sgaak1vg3");
await p.waitForSelector(".check .option, .check .option-right", { timeout: 8000 }).catch(() => {});
await p.locator(".check .options button, .check .option").first().click().catch(() => {});
await p.waitForTimeout(120);
await p.screenshot({ path: `${OUT}/12-motion-check.png`, clip: { x: 330, y: 80, width: 780, height: 700 } });
await p.waitForTimeout(160);
await p.screenshot({ path: `${OUT}/12b-motion-settled.png`, clip: { x: 330, y: 80, width: 780, height: 700 } });

// 14: focus-visible и hover легенды — слои, которых судьи не видели ни разу
await open("#reviews");
await p.waitForSelector(".empty-plate a, .empty-plate button, .reviews .btn-primary", { timeout: 5000 }).catch(() => {});
await p.keyboard.press("Tab").catch(() => {});
await p.keyboard.press("Tab").catch(() => {});
await p.waitForTimeout(150);
await p.screenshot({ path: `${OUT}/14-focus-empty.png`, clip: { x: 380, y: 280, width: 700, height: 420 } });
await open("#");
await p.hover(".map-notes summary");
await p.waitForTimeout(250);
await p.screenshot({ path: `${OUT}/14b-legend-hover.png`, clip: { x: 980, y: 700, width: 460, height: 180 } });

console.log("иконки:", JSON.stringify(hist, null, 1));
await b.close();

// Проверка на taste: каждый элемент хрома карты должен принимать клик сам
// себя. a11y-скан этого не видит — он проверяет имена и контраст, а налезающий
// слой остаётся невидимым для него; в прогоне 2026-12-19 так и пропала
// шестерёнка «Вид графа» на десктопных ширинах.
//   BASE=http://127.0.0.1:8899 node ui-test/2026-12-10b/chrome-hit.mjs
const B = process.env.BASE ?? "http://127.0.0.1:8899";
const WIDTHS = [1800, 1440, 1280, 1024, 880, 768, 375];
const LOOKS = ["v2", "console"];
const CONTROLS = [
  { sel: ".graph-gear", name: "Вид графа" },
  { sel: ".map-chains", name: "Цепочки" },
  { sel: ".capsule-menu", name: "Меню" },
  { sel: ".capsule-search", name: "Поиск по узлам" },
  { sel: ".map-notes", name: "Обозначения карты" },
  { sel: ".rail-collapse", name: "Свернуть список" },
];

const { chromium } = await import("playwright");
const browser = await chromium.launch();
const bad = [];
for (const look of LOOKS) {
  for (const w of WIDTHS) {
    const page = await browser.newPage({ viewport: { width: w, height: 900 } });
    // вид хранится в localStorage: датасет, выставленный извне, приложение
    // затирает своим значением на первом же рендере
    await page.addInitScript((l) => {
      localStorage.setItem("lth.look", l);
    }, look);
    await page.goto(`${B}/#`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1800);
    const seen = await page.evaluate((controls) => {
      const out = [];
      for (const c of controls) {
        const el = document.querySelector(c.sel);
        if (el === null) {
          out.push({ ...c, есть: false });
          continue;
        }
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.height === 0 || box.right < 0 || box.bottom < 0 || box.left > innerWidth || box.top > innerHeight) {
          // кнопка lives in a collapsed rail or an off-screen panel: there is
          // nothing to click and nothing to blame — the control is simply away
          out.push({ ...c, есть: true, скрыт: true });
          continue;
        }
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        out.push({
          ...c,
          есть: true,
          сам: hit !== null && (hit === el || el.contains(hit)),
          чем: hit === null ? "ничего" : (hit.closest("button,input,a,details,summary")?.className ?? hit.tagName),
        });
      }
      return out;
    }, CONTROLS);
    const broken = seen.filter((r) => r.есть && r.сам === false);
    console.log(
      `${look} ${w}px: ` +
        seen.map((r) => `${r.name} ${r.скрыт ? "—" : r.сам ? "·" : "✗"}`).join("  "),
    );
    for (const b of broken) bad.push(`${look} ${w}px — «${b.name}» принимает клик «${String(b.чем).slice(0, 40)}»`);
    // капсула живёт внутри .stage, а затемнение под поиском — .stage::after:
    // стоило капсуле угодить под scrim, поиск стал бы тёмным пятном. Пиксели
    // лупы до и после фокуса обязаны совпасть побитово, а ряд карты — измениться
    if (w === 1440 || w === 375) {
      const box = await page.evaluate(() => {
        const b = document.querySelector(".capsule").getBoundingClientRect();
        const m = document.querySelector(".graph-wrap").getBoundingClientRect();
        return { лупа: { x: b.x + 6, y: b.y + b.height / 2 - 8, width: 16, height: 16 },
                 карта: { x: m.x + 40, y: m.y + m.height / 2, width: 16, height: 16 } };
      });
      const до = await page.screenshot({ clip: box.лупа });
      const картаДо = await page.screenshot({ clip: box.карта });
      await page.focus(".capsule-search");
      await page.waitForTimeout(400);
      if (Buffer.compare(до, await page.screenshot({ clip: box.лупа })) !== 0)
        bad.push(`${look} ${w}px — затемнение поиска легло поверх самой капсулы`);
      if (Buffer.compare(картаДо, await page.screenshot({ clip: box.карта })) === 0)
        bad.push(`${look} ${w}px — поиск не гасит карту (scrim не лёг на мир)`);
    }
    await page.close();
  }
}
await browser.close();
if (bad.length > 0) {
  console.log("\nпод кликом не свой элемент:");
  for (const line of bad) console.log("  " + line);
}
console.log(`\nитог: ${bad.length === 0 ? "весь хром принимает клик сам на себя" : `${bad.length} наложений`}`);
process.exit(bad.length === 0 ? 0 : 1);

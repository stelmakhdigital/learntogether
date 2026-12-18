import { chromium } from "playwright";
import { resolve } from "node:path";
const b = await chromium.launch();
for (const v of ["v1","v2","v3","v4","v5"]) {
  for (const w of [375,768,1440]) {
    const p = await b.newPage({ viewport: { width: w, height: 700 } });
    await p.goto(`file://${resolve(`mockups/redesign-5/${v}.html`)}?shot=1#home`, { waitUntil: "load" });
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(100);
    const r = await p.evaluate(() => {
      const bodyW = document.body.scrollWidth;
      const over = [...document.querySelectorAll("body *")].filter(el => {
        const rc = el.getBoundingClientRect();
        if (rc.width <= 0) return false;
        return rc.right > innerWidth + 1 || rc.left < -1;
      }).map(el => ({ tag: el.tagName, cls: el.className, right: Math.round(el.getBoundingClientRect().right), text: (el.textContent||"").slice(0,40) }));
      const scrollRows = [...document.querySelectorAll(".rail-nav, .nav-group, .tabs, .modes")].map(el => ({ cls: el.className, sw: el.scrollWidth, cw: el.clientWidth }));
      return { bodyW, over: over.slice(0,10), scrollRows };
    });
    console.log(v, w, JSON.stringify(r));
    await p.close();
  }
}
await b.close();

import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#graph", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
const r = await p.evaluate(() => {
  const el = document.querySelector(".map-notes");
  return { openAttr: el?.hasAttribute("open"), openProp: el?.open, outer: el?.outerHTML.slice(0,200), size: document.querySelector(".graph-canvas")?.clientWidth };
});
console.log(JSON.stringify(r,null,2));
await b.close();

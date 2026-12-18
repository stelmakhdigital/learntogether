import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1024, height: 768 } });
await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#graph", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
const r = await p.evaluate(() => {
  const rect = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,w:r.width,h:r.height}; };
  return { capsule: rect(".capsule"), search: rect("input.capsule-search"), composer: rect(".home-composer"), notes: rect(".map-notes"), chains: rect(".map-chains"), gear: rect(".graph-gear") };
});
console.log(JSON.stringify(r,null,2));
await b.close();

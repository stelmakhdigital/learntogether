import { chromium } from "playwright";
const b = await chromium.launch();
for (const [w,h] of [[1440,900],[1024,768],[768,1024],[375,812]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#graph", { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  const r = await p.evaluate(() => {
    const el = document.querySelector(".map-notes"); const cs = el ? getComputedStyle(el) : null;
    const rect = el ? el.getBoundingClientRect() : null;
    return { open: el?.open, rect: rect ? {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, w: rect.width, h: rect.height} : null, style: cs ? {insetBlockEnd: cs.insetBlockEnd, insetBlockStart: cs.insetBlockStart, top: cs.top, bottom: cs.bottom, position: cs.position} : null };
  });
  console.log(w+"x"+h, JSON.stringify(r));
  await p.close();
}
await b.close();

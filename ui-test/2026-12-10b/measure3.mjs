import { chromium } from "playwright";
const b = await chromium.launch();
for (const [w,h] of [[1440,900],[1024,768],[768,1024],[375,812]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#graph", { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  const r = await p.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const rect = (el) => el ? {left: el.getBoundingClientRect().left, top: el.getBoundingClientRect().top, right: el.getBoundingClientRect().right, bottom: el.getBoundingClientRect().bottom, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height} : null;
    return { legend: rect(q(".map-notes")), composer: rect(q(".home-composer")), notesOpen: q(".map-notes")?.open ?? null };
  });
  console.log(w+"x"+h, JSON.stringify(r));
  await p.close();
}
await b.close();

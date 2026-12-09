import { chromium } from "playwright";
const b = await chromium.launch();
const m = await b.newPage({ viewport: { width: 375, height: 780 } });
await m.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
await m.waitForTimeout(1200);
// replicate what audit does before check: does audit open details? emulate by opening all
console.log(await m.evaluate(() => {
  const el = [...document.querySelectorAll("button")].find((e) => (e.textContent || "").includes("Производная"));
  if (!el) return "button not rendered (details closed)";
  const out = [];
  for (let n = el.parentElement; n; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    const r = n.getBoundingClientRect();
    out.push(`${n.className} bottom=${Math.round(r.bottom)} top=${Math.round(r.top)} scrollTop=${n.scrollTop} scrollH=${n.scrollHeight} clientH=${n.clientHeight} inContent=${Math.round(el.getBoundingClientRect().top - r.top + n.scrollTop)}`);
  }
  return out.join("\n");
}));
await b.close();

import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const shots = [
  ["#", "world-home"],
  ["#ses_fkgvg4sdnsxz2sgl27he0x4k", "world-lesson"],
  ["#chains", "world-chains"],
  ["#reviews", "world-reviews"],
  ["#settings", "world-settings"],
];
for (const [route, name] of shots) {
  await p.goto("http://127.0.0.1:8789/" + route, { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  if (route.includes("ses_")) { await p.click(".sheet button:nth-child(3)"); await p.waitForTimeout(400); }
  await p.screenshot({ path: `/tmp/world/${name}.png` });
}
await p.click(".graph-gear").catch(() => {});
await p.waitForTimeout(400);
await p.screenshot({ path: "/tmp/world/world-panel.png" });
const m = await b.newPage({ viewport: { width: 375, height: 780 } });
await m.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
await m.waitForTimeout(1200);
await m.screenshot({ path: "/tmp/world/world-mobile.png" });
await b.close();
console.log("мир снят");

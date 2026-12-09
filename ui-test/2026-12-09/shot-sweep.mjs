import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:8789";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
for (const route of ["#", "#reviews", "#decks", "#settings"]) {
  await p.goto(`${base}/${route}`, { waitUntil: "networkidle" });
  await p.waitForTimeout(900);
  await p.screenshot({ path: `/tmp/sw2${route.replace(/[#/]/g, "") || "home"}.png` });
}
await p.goto(`${base}/#ses_scjn3a2e3d9sch5sgaak1vg3`, { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
await p.click(".sheet button:nth-child(3)");
await p.waitForTimeout(500);
await p.screenshot({ path: "/tmp/sw2-practice.png" });
const mob = await b.newPage({ viewport: { width: 375, height: 780 } });
await mob.goto(`${base}/#`, { waitUntil: "networkidle" });
await mob.waitForTimeout(1200);
await mob.screenshot({ path: "/tmp/sw2-mobile-home.png" });
await mob.goto(`${base}/#ses_fkgvg4sdnsxz2sgl27he0x4k`, { waitUntil: "networkidle" });
await mob.waitForTimeout(1200);
await mob.screenshot({ path: "/tmp/sw2-mobile-lesson.png" });
await b.close();
console.log("свип снят");

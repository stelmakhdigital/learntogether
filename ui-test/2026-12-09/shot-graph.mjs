import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
await p.waitForTimeout(3000);
await p.screenshot({ path: "/tmp/cmp/b-graph2.png" });
await b.close();
console.log("снят");

import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/#ses_fkgvg4sdnsxz2sgl27he0x4k", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
// развернуть лист в полный рост, чтобы видеть карточку и композер целиком
await p.click(".sheet-state-full, .sheet button[aria-label*='полн'], .sheet button:nth-child(3)");
await p.waitForTimeout(600);
await p.locator(".check").last().scrollIntoViewIfNeeded();
await p.screenshot({ path: "/tmp/ref-open.png" });
// ответить: карточка becomes graded — скрин оценённой
await p.locator(".check").last().locator(".options > button").first().click();
await p.locator(".thinking-actions .btn-primary").last().click();
await p.waitForTimeout(2500);
await p.locator(".check").last().scrollIntoViewIfNeeded();
await p.screenshot({ path: "/tmp/ref-graded.png" });
await b.close();
console.log("снято");

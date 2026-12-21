import { chromium } from "playwright";
const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
for (const [name, act] of [["round1-home", async () => {}], ["round1-lesson", async (p) => { await p.locator("[class*=queue]").getByText("Указатель", { exact: false }).first().click(); await t(2000); }], ["round1-set", async (p) => { await p.getByRole("button", { name: "Настройки" }).first().click(); await t(700); }]]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "commit" });
  await t(2200); await act(p);
  await p.screenshot({ path: `.tmp/${name}.png` });
  await p.close();
}
await b.close(); console.log("shots");

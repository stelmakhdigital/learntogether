import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#settings", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
const r = await p.evaluate(() => {
  const pane = document.querySelector(".settings-pane");
  const body = document.querySelector(".settings-body");
  const sec = pane?.firstElementChild;
  const nav = document.querySelector(".settings-nav");
  const rect = (el) => el ? {top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, height: el.getBoundingClientRect().height} : null;
  return { pane: rect(pane), body: rect(body), sec: rect(sec), nav: rect(nav), paneStyle: pane ? getComputedStyle(pane).justifyContent + " / " + getComputedStyle(pane).alignContent + " / " + getComputedStyle(pane).display : null };
});
console.log(JSON.stringify(r, null, 2));
await b.close();

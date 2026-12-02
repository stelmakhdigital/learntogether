import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
const out = process.argv[2] ?? "/tmp/full";
mkdirSync(out, { recursive: true });
const LESSON = readFileSync("/tmp/lesson-id", "utf8").trim();
const b = await chromium.launch();
const look = process.argv[3] ?? "";
for (const theme of ["dark-ink", "light-paper"]) {
  for (const w of [1440, 375]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } });
    const suf = (theme === "dark-ink" ? "" : "-light") + (look ? "-" + look : "");
    await p.addInitScript(([th, lk]) => {
      localStorage.setItem("lth.theme", th);
      if (lk) localStorage.setItem("lth.look", lk);
    }, [theme, look]);
    const url = "http://127.0.0.1:8789/?token=dev-token";
    const shot = async (name) => p.screenshot({ path: `${out}/${name}-${w}${suf}.png` });
    await p.goto(url, { waitUntil: "networkidle" });
    await p.waitForTimeout(600);
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.waitForTimeout(150);
    await shot("list");
    await p.goto(url + "#" + LESSON, { waitUntil: "networkidle" });
    await p.waitForTimeout(800);
    await shot("lesson");
    await p.goto(url + "#reviews", { waitUntil: "networkidle" });
    await p.waitForTimeout(500);
    await shot("reviews");
    await p.goto(url, { waitUntil: "networkidle" });
    await p.waitForTimeout(400);
    await p.click(".rail-settings").catch(async () => { await p.click("header button:last-child"); });
    await p.waitForTimeout(500);
    const panes = ["provider", "appearance", "prompts", "dictation", "repetitions", "plugins", "jobs", "privacy", "data"];
    for (const pane of panes) {
      await p.click(`.settings-nav button >> nth=${panes.indexOf(pane)}`).catch(() => {});
      await p.waitForTimeout(220);
      await p.screenshot({ path: `${out}/settings-${pane}-${w}${suf}.png` });
    }
    await p.close();
  }
}
await b.close();
console.log("full shots ->", out);

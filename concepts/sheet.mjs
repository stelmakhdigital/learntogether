/**
 * Контактный лист кадров: node concepts/sheet.mjs лист-файл.png shots/a-cabinet-list.png ...
 * Нужен, чтобы судья/человек смотрел девять экранов одной картинкой, а не девять файлов.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [out, ...files] = process.argv.slice(2);
if (!out || files.length < 2) { console.error("нужны файл вывода и список кадров"); process.exit(1); }
mkdirSync("concepts/.tmp", { recursive: true });
const cells = files.map((f) => `<figure><img src="../${f}"><figcaption>${f.replace(/^shots\//, "").replace(/\.png$/, "")}</figcaption></figure>`).join("");
const page = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0b0d10;color:#e9e6e0;font:13px/1.4 ui-monospace,monospace;padding:16px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
figure{margin:0}img{width:100%;display:block;border:1px solid #262d35}
figcaption{padding:5px 2px;color:#8b949b}</style><div class="grid">${cells}</div>`;
writeFileSync("concepts/.tmp/sheet.html", page);
const { chromium } = await import("playwright");
const b = await chromium.launch({ args: ["--no-sandbox"] });
const p = await (await b.newContext({ viewport: { width: 2200, height: 1400 } })).newPage();
await p.goto(`file://${join(process.cwd(), "concepts/.tmp/sheet.html")}`, { waitUntil: "load" });
await p.waitForTimeout(400);
await p.screenshot({ path: out, fullPage: true });
await b.close();
console.log(out);

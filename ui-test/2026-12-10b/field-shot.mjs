/** Кадр карты с включёнными территориями (ничего не переключаем). */
import { chromium } from "playwright";
import { existsSync, unlinkSync } from "node:fs";
import { seedGraph, serve } from "./fixture.mjs";

const DB = ".tmp/field-shot.db";
const PORT = Number(process.env.LTH_PORT ?? 8829);
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) unlinkSync(f);
seedGraph(Number(process.env.NODES ?? 120), DB);
const { stop } = await serve(DB, PORT);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".graph-canvas");
await page.waitForTimeout(Number(process.env.WAIT ?? 9000));
await page.locator(".graph-wrap").screenshot({ path: ".tmp/field-shot.png" });
/* Сколько поля на холсте территорий и какой оно даёт подъём: глаз на кадр с
   подъёмом в 10 уровней над чёрным не смотрит, смотрит прибор. */
const paint = await page.evaluate(() => {
  const c = document.querySelector(".graph-regions");
  if (c === null) return { pixels: 0, lift: 0, alpha: 0 };
  const g = c.getContext("2d");
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let pixels = 0;
  let lift = 0;
  let alpha = 0;
  const bg = 14 * 255;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) continue;
    pixels += 1;
    alpha += d[i + 3];
    const a = d[i + 3] / 255;
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    lift += (l * a + bg / 255 * (1 - a)) * (255 / 255) - 14;
  }
  return { pixels, lift: pixels === 0 ? 0 : lift / pixels, alpha: pixels === 0 ? 0 : alpha / pixels };
});
console.log(`поле: пикселей ${paint.pixels}, альфа в среднем ${paint.alpha.toFixed(0)}/255, подъём фона ${paint.lift.toFixed(1)}`);
await browser.close();
stop();
console.log("кадр: .tmp/field-shot.png");

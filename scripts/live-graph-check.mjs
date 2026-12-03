/** Что мерим на карте: кегль подписей после вписывания камеры, наложения плашек,
 * контраст подписи к плашке. Числа, а не «на глаз читается». */
const [token] = process.argv.slice(2);
const { chromium } = await import("playwright");
const b = await chromium.launch({ args: ["--no-sandbox"] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
await p.goto(`http://127.0.0.1:4200/?token=${token}`, { waitUntil: "load" });
await p.waitForSelector(".map-home canvas");
await p.waitForTimeout(900);

const out = await p.evaluate(() => {
  const spans = [...document.querySelectorAll(".graph-labels span")];
  const boxes = spans.map((s) => ({ r: s.getBoundingClientRect(), cs: getComputedStyle(s) }));
  let over = 0;
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].r, c = boxes[j].r;
      if (a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom) over++;
    }
  const lum = (c) => {
    const [r, g, bl] = c.match(/[\d.]+/g).slice(0, 3).map((v) => {
      const x = Number(v) / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const first = boxes[0];
  // the plate is translucent: composite it over the map background
  const mix = (fg, alpha, bg) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
  const parse = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const bgMap = parse(getComputedStyle(document.querySelector(".map-home")).backgroundColor);
  const plate = first ? parse(first.cs.backgroundColor) : [0, 0, 0];
  const aPlate = first.cs.backgroundColor.includes("color") || first.cs.backgroundColor.startsWith("rgb") ? (first.cs.backgroundColor.match(/\/\s*([\d.]+)/)?.[1] ? Number(first.cs.backgroundColor.match(/\/\s*([\d.]+)/)[1]) : 1) : 1;
  const plateOnMap = mix(plate, aPlate, bgMap.length ? bgMap : [13, 16, 19]);
  const ink = first ? parse(first.cs.color) : [233, 233, 233];
  const L = (rgb) => lum(`rgb(${rgb.join(",")})`);
  const contrast = (L(ink) + 0.05) / (L(plateOnMap) + 0.05);
  return {
    подписей: spans.length,
    кегль: first ? first.cs.fontSize : "нет",
    наложений: over,
    контраст: +contrast.toFixed(1),
    вне_окна: boxes.filter((x) => x.r.right > innerWidth || x.r.bottom > innerHeight || x.r.left < 0 || x.r.top < 0).length,
  };
});
console.log("карта:", JSON.stringify(out));
console.log("ошибки:", errs.length ? errs.slice(0, 2) : "нет");
await p.screenshot({ path: "concepts/shots/live-map-shapes.png" });
await b.close();

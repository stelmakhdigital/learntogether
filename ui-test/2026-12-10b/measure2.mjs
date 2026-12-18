import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 375, height: 812 } });
await p.goto("http://127.0.0.1:8789/?look=console&theme=coal-paper#chains", { waitUntil: "networkidle" });
await p.waitForTimeout(1600);
const r = await p.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const rect = (el) => el ? {top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width} : null;
  const sheet = q(".sheet"); const canvas = q(".graph-canvas"); const home = q(".map-home"); const stage = q(".stage");
  const cs = home ? getComputedStyle(home) : null;
  const canvasData = canvas ? canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data : null;
  let nonBg = 0; if (canvasData) { for (let i=0;i<canvasData.length;i+=4) { if (canvasData[i] > 20 || canvasData[i+1] > 20) nonBg++; } }
  return { sheet: rect(sheet), canvas: rect(canvas), home: rect(home), stage: rect(stage), homeStyle: cs ? cs.filter + " / " + cs.display + " / " + cs.opacity : null, canvasNonBg: nonBg, canvasSize: canvas ? {w: canvas.width, h: canvas.height} : null };
});
console.log(JSON.stringify(r, null, 2));
await b.close();

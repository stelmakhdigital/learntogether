#!/usr/bin/env node
// Desktop smoke: xvfb + CDP, no display required, no test framework needed.
// Proves the shipped chain: electron shell -> child server -> window with the
// real UI and a live v1 call inside it.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = 8899;
const CDP = 9333;
const timeout = (ms, what) => {
  const timer = setTimeout(() => {
    console.error(`smoke: ${what}`);
    process.exit(1);
  }, ms);
  return () => clearTimeout(timer);
};

const here = fileURLToPath(new URL(".", import.meta.url));
const electronBin = process.env.LTH_ELECTRON ?? `${here}../apps/desktop/node_modules/.bin/electron`;
// --no-sandbox only for the headless smoke: the SUID helper needs root chown,
// which a dev box does not do. The shipped app keeps the sandbox.
const child = spawn("xvfb-run", ["-a", electronBin, ".", "--no-sandbox", `--remote-debugging-port=${CDP}`], {
  cwd: fileURLToPath(new URL("../apps/desktop/", import.meta.url)),
  env: { ...process.env, LTH_PORT: String(PORT), LTH_DB: "/tmp/lth-smoke/app.db" },
  stdio: ["ignore", "inherit", "inherit"],
  // own process group: the electron tree spawns a node server; killing the
  // group leaves no orphan holding the port
  detached: true,
});
const killTree = () => {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // already gone
  }
};
const giveUp = timeout(60_000, "окно не появилось за 60 с");

const listUrl = `http://127.0.0.1:${CDP}/json/list`;
let target;
for (let attempt = 0; attempt < 60 && target === undefined; attempt += 1) {
  await new Promise((sleep) => setTimeout(sleep, 500));
  try {
    const list = await fetch(listUrl).then((r) => r.json());
    target = list.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  } catch {
    // CDP ещё не поднялся — это нормально на первых секундах.
  }
}
if (target === undefined) {
  console.error("smoke: страница приложения не найдена в CDP");
  killTree();
  process.exit(1);
}

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((done, fail) => {
  socket.onopen = done;
  socket.onerror = () => fail(new Error("websocket to CDP failed"));
  setTimeout(() => fail(new Error("websocket open timed out")), 10_000).unref();
});
// Hard deadline for the whole CDP conversation: a hung page is a red smoke,
// not a hung CI minute. The shell pass opens a sheet at three widths and waits on
// each transition, so the budget is for that, not for a slow boot.
const deadline = setTimeout(() => {
  console.error("smoke: CDP завис — страница не ответила за 90 с");
  killTree();
  process.exit(1);
}, 90_000);
let id = 0;
const send = (method, params = {}) =>
  new Promise((done) => {
    const myId = ++id;
    const onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id === myId) {
        socket.removeEventListener("message", onmessage);
        done(message.result);
      }
    };
    socket.addEventListener("message", onmessage);
    socket.send(JSON.stringify({ id: myId, method, params }));
  });

// A real v1 roundtrip inside the window, retried until the page JS has had
// its turn: the token arrives in the URL and only becomes usable after the
// app moved it into sessionStorage.
let verdict = { status: 0, count: -1 };
for (let attempt = 0; attempt < 40; attempt += 1) {
  const probe = await send("Runtime.evaluate", {
    expression: `(async () => {
      const token = sessionStorage.getItem("lth.token");
      if (!token) return JSON.stringify({ status: 0, count: -1 });
      const res = await fetch("/v1/sessions", { headers: { authorization: "Bearer " + token } });
      const rows = await res.json();
      return JSON.stringify({ status: res.status, count: Array.isArray(rows) ? rows.length : -1 });
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  verdict = JSON.parse(probe.result.value);
  if (verdict.status === 200) break;
  await new Promise((sleep) => setTimeout(sleep, 250));
}
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync("/tmp/lth-desktop.png", Buffer.from(shot.data, "base64"));
const title = (await send("Runtime.evaluate", { expression: "document.title", returnByValue: true })).result.value;

// The shell inside the shipped window, at the widths the product is judged on.
// Emulation.setDeviceMetricsOverride moves the CSS viewport (media queries, sheet
// heights), which is what the layout answers to; the OS window stays as Electron
// opened it. The promise under test: the map survives every sheet.
const shellAt = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const canvasBefore = document.querySelector(".map-home canvas");
  location.hash = "#lessons";
  await wait(800);
  const sheet = document.querySelector(".sheet");
  const box = sheet?.getBoundingClientRect();
  const out = {
    ширина: innerWidth,
    холст: !!document.querySelector(".map-home canvas"),
    тотЖе: document.querySelector(".map-home canvas") === canvasBefore,
    лист: box ? [Math.round(box.width), Math.round(box.height)] : null,
    заголовок: document.querySelector(".sheet-title")?.textContent ?? null,
    связи: !!document.querySelector(".graph-list"),
    горизонт: document.documentElement.scrollWidth > innerWidth + 1,
  };
  location.hash = "";
  await wait(500);
  out.листЗакрыт = !document.querySelector(".sheet");
  return JSON.stringify(out);
})()`;

const broken = [];
for (const [w, h] of [[1440, 900], [768, 900], [375, 780]]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await new Promise((sleep) => setTimeout(sleep, 600));
  const verdictShell = JSON.parse(
    (await send("Runtime.evaluate", { expression: shellAt, awaitPromise: true, returnByValue: true })).result.value,
  );
  console.log(`окно ${w}:`, JSON.stringify(verdictShell));
  const shotWidth = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`/tmp/lth-desktop-${w}.png`, Buffer.from(shotWidth.data, "base64"));
  if (!verdictShell.холст || !verdictShell.тотЖе) broken.push(`${w}: холст пропал или пересоздался`);
  if (verdictShell.лист === null || verdictShell.лист[1] < 200) broken.push(`${w}: лист не поднялся`);
  if (!verdictShell.листЗакрыт) broken.push(`${w}: лист не закрылся`);
  if (verdictShell.горизонт) broken.push(`${w}: горизонтальный скролл`);
}
await send("Emulation.clearDeviceMetricsOverride");

giveUp();
clearTimeout(deadline);
console.log("title:", title, "| v1:", verdict.status, "сессий:", verdict.count, "| скрин: /tmp/lth-desktop.png");
if (verdict.status !== 200 || !title) {
  console.error("smoke: окно не показало живой интерфейс");
  killTree();
  process.exit(1);
}
if (broken.length > 0) {
  for (const line of broken) console.error("smoke: " + line);
  killTree();
  process.exit(1);
}
console.log("desktop smoke зелёный");
killTree();
process.exit(0);

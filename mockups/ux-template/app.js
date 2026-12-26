/* Шаблон: каркас экранов + правильный рендер карты.
   Две модели подписей: «как надо» (плашка, бюджет по зуму, поле без панели)
   и «как сейчас» (все подписи сразу, серифом, поверх рёбер, режутся панелью),
   чтобы разница читалась одним переключателем. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ── экраны ────────────────────────────────────────────────────────────── */

const stage = $("#stage");
const app = $("#app");
const scrim = document.createElement("div");
scrim.className = "scrim";
scrim.hidden = true;
stage.insertBefore(scrim, $("#legend"));

let screen = "map";

function show(name) {
  screen = name;
  const dockOpen = ["lesson", "chains", "plans", "reviews"].includes(name);
  $$(".dock, .page").forEach((el) => { el.hidden = el.dataset.screen !== name; });
  stage.classList.toggle("dock-open", dockOpen);
  scrim.hidden = !dockOpen;
  $("#mapComposer").style.display = dockOpen || name === "audit" ? "none" : "";
  $("#legend").style.display = name === "audit" ? "none" : "";
  $$(".nav-item").forEach((el) => el.removeAttribute("aria-current"));
  const active = $$(".nav-item").find((el) => el.dataset.screen === name);
  if (active && name !== "map") active.setAttribute("aria-current", "page");
  // свободная область изменилась → кадр перестраивается, если его не сдвигали руками
  if (touched) drawMap(); else fit();
  drawGuides();
}

$$("[data-screen]").forEach((el) => el.addEventListener("click", () => show(el.dataset.screen)));
$("#railToggle").addEventListener("click", () => {
  if (innerWidth <= 760) app.classList.toggle("rail-open");
  else app.classList.toggle("rail-min");
  requestAnimationFrame(() => { resize(); drawGuides(); });
});

/* ── данные карты (чистые заголовки: без fence и code-span) ─────────────── */

const N = [
  ["aim", "Понять и уметь применять указатели в Go", "aim", 0, -40, 1],
  ["go", "Указатели в Go", "concept", -330, 30, 0.9],
  ["addr", "Адрес переменной (&x)", "concept", -560, -60, 0.7],
  ["deref", "Разыменование (*p)", "concept", -585, 120, 0.5],
  ["copy", "Копирование адреса, а не значения", "concept", -700, 20, 0.2],
  ["alias", "Указатель как алиас: один объект вместо копии", "concept", -120, 250, 0.6],
  ["store", "Хранение указателя: алиас живёт дальше", "concept", 40, 330, 0.3],
  ["local", "Указатель на локальную переменную", "concept", 175, 250, 0.2],
  ["escape", "Escape-анализ: значение уходит в кучу", "concept", 300, 120, 0.4],
  ["slice", "Слайс, map, chan уже содержат указатель", "concept", -250, 400, 0.8],
  ["header", "Шапка слайса: указатель + длина + ёмкость", "concept", -430, 470, 0.5],
  ["sliceCopy", "Копия слайса: общий массив, своя длина", "concept", -250, 560, 0.3],
  ["strdesc", "Дескриптор строки: указатель + длина", "concept", -60, 500, 0.1],
  ["method", "Метод — функция с ресивером-аргументом", "concept", 420, 330, 0.7],
  ["ptrrecv", "Pointer receiver меняет оригинал", "concept", 560, 400, 0.4],
  ["decl", "Метод объявлен так: func (c *Counter) Inc()", "concept", 620, 250, 0.15],
  ["cache", "Структура Cache хранит user *User", "concept", 700, 130, 0.1],
  ["sugar", "Сахар: c.Inc() — это (&c).Inc()", "concept", 760, 330, 0.1],
  ["choice", "Четыре вопроса выбора T или *T", "concept", -40, 100, 0.85],
  ["cost", "Стоимость чтения указателя", "concept", -220, 180, 0.35],
  ["nil", "Nil как третье состояние", "concept", 130, -10, 0.45],
  ["predict", "Предскажи результат", "question", 480, -60, 0.2],
  ["print", "Что напечатает этот код на Go?", "question", 610, 40, 0.1],
  ["whyT", "Почему для мелкого аргумента лучше T, а не *T", "question", -430, 210, 0.25],
  ["short", "Коротко: два числа в стеке", "question", 330, -140, 0.1],
  ["src", "Только про картинку с ящиком и бумажками", "source", -720, -180, 0.3],
];

const nodes = N.map(([id, title, kind, x, y, rating]) => ({
  id, title, kind, x, y, rating,
  raw: kind === "concept" && /[(&*]|func/.test(title) ? "`" + title + "`" : title,
  degree: 0,
}));
const byId = new Map(nodes.map((n) => [n.id, n]));

const E = [
  ["addr", "go"], ["deref", "go"], ["copy", "addr"], ["alias", "go"], ["store", "alias"],
  ["local", "escape"], ["escape", "go"], ["slice", "alias"], ["header", "slice"],
  ["sliceCopy", "header"], ["strdesc", "header"], ["method", "go"], ["ptrrecv", "method"],
  ["decl", "method"], ["cache", "ptrrecv"], ["sugar", "ptrrecv"], ["choice", "go"],
  ["cost", "choice"], ["nil", "choice"], ["predict", "escape"], ["print", "ptrrecv"],
  ["whyT", "cost"], ["short", "cost"], ["src", "addr"], ["go", "aim"], ["choice", "aim"],
  ["slice", "aim"], ["method", "aim"], ["nil", "aim"],
];
for (const [a, b] of E) { const x = byId.get(a), y = byId.get(b); if (x) x.degree++; if (y) y.degree++; }

const CLUSTERS = [
  { key: "base", color: "hsl(210 40% 42%)", ids: ["go", "addr", "deref", "copy", "src", "whyT", "cost"] },
  { key: "slice", color: "hsl(185 35% 38%)", ids: ["slice", "header", "sliceCopy", "strdesc"] },
  { key: "method", color: "hsl(38 45% 40%)", ids: ["method", "ptrrecv", "decl", "cache", "sugar", "predict", "print", "short"] },
  { key: "choice", color: "hsl(330 28% 40%)", ids: ["aim", "alias", "store", "local", "escape", "choice", "nil"] },
];

/* ── холст ──────────────────────────────────────────────────────────────── */

const canvas = $("#map");
const ctx = canvas.getContext("2d");
let dpr = 1, W = 0, H = 0;
const t = { k: 1, x: 0, y: 0 };
let hover = null;
let touched = false;   // вручную трогали камеру → не перестраивать кадр

function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  const r = stage.getBoundingClientRect();
  W = r.width; H = r.height;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* свободный прямоугольник карты: панель, композер и легенда отняты */
function freeBox() {
  const dockOpen = stage.classList.contains("dock-open");
  const dockW = dockOpen ? $(".dock:not([hidden])")?.getBoundingClientRect().width || 0 : 0;
  const composerVisible = $("#mapComposer").style.display !== "none";
  const composerH = composerVisible ? $("#mapComposer").getBoundingClientRect().height : 0;
  const legend = $("#legend");
  const legendVisible = legend.style.display !== "none" && !legend.classList.contains("legend-hidden");
  const legendH = legendVisible ? legend.getBoundingClientRect().height + 32 : 0;
  return {
    x: 16,
    y: 62,
    w: Math.max(240, W - dockW - 32),
    h: Math.max(200, H - Math.max(composerH + 32, legendH) - 78),
    legendH,
  };
}

const tx = (x) => t.x + x * t.k;
const ty = (y) => t.y + y * t.k;

function radius(n) {
  const base = n.kind === "aim" ? 11 : n.kind === "question" ? 6.5 : n.kind === "source" ? 6 : 8;
  return Math.max(2.5, base * Math.min(2.1, 0.6 + t.k * 0.55) + n.degree * 0.28 * t.k);
}

function labelBudget() {
  // «как надо»: подписи открываются по мере приближения камеры.
  // Пороги выставлены так, чтобы дефолтный вписанный кадр давал кончёры,
  // а не пустую карту и не стену текста.
  if (t.k < 0.45) return "aim";
  if (t.k < 0.8) return "hubs";
  return "all";
}

function wrap(text, maxW, maxLines = 2) {
  const words = text.split(" ");
  const lines = [];
  let rest = words;
  while (rest.length && lines.length < maxLines) {
    let take = 0, acc = 0;
    while (take < rest.length) {
      const w = ctx.measureText(rest.slice(0, take + 1).join(" ")).width;
      if (w > maxW) break;
      take++; acc = w;
    }
    if (take === 0) { lines.push(ctx.measureText(rest[0]).width > maxW ? rest[0].slice(0, 14) + "…" : rest[0]); break; }
    lines.push(rest.slice(0, take).join(" "));
    rest = rest.slice(take);
  }
  if (rest.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\s*$/, "") + " …";
  return lines;
}

function plate(x, y, w, h) {
  const r = 5;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
  ctx.fill();
  if (ctx.roundRect) { ctx.strokeStyle = "rgb(255 255 255 / 8%)"; ctx.lineWidth = 1; ctx.stroke(); }
}

function drawMap() {
  if (!W) resize();
  ctx.clearRect(0, 0, W, H);
  const box = freeBox();

  // фон карты и сетка
  ctx.fillStyle = cssVar("--map-bg");
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgb(240 230 214 / 4.5%)";
  const step = 26 * t.k;
  for (let gx = ((t.x % step) + step) % step; gx < W; gx += step)
    for (let gy = ((t.y % step) + step) % step; gy < H; gy += step) ctx.fillRect(gx, gy, 1, 1);

  // территории: мягкие пятна кластеров
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const c of CLUSTERS) {
    const pts = c.ids.map((id) => byId.get(id)).filter(Boolean);
    const cx = pts.reduce((s, n) => s + tx(n.x), 0) / pts.length;
    const cy = pts.reduce((s, n) => s + ty(n.y), 0) / pts.length;
    const spread = Math.max(...pts.map((n) => Math.hypot(tx(n.x) - cx, ty(n.y) - cy)), 60);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, spread + 90);
    g.addColorStop(0, c.color.replace(")", " / 34%)"));
    g.addColorStop(1, "rgb(0 0 0 / 0%)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, spread + 90, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // рёбра
  const edge = cssVar("--edge");
  ctx.lineWidth = Math.max(0.6, 1.1 * t.k);
  ctx.strokeStyle = edge;
  for (const [a, b] of E) {
    const na = byId.get(a), nb = byId.get(b);
    if (!na || !nb) continue;
    const x1 = tx(na.x), y1 = ty(na.y), x2 = tx(nb.x), y2 = ty(nb.y);
    ctx.globalAlpha = t.k < 0.7 ? 0.5 : 0.75;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    const mx = (x1 + x2) / 2 + (y2 - y1) * 0.06;
    const my = (y1 + y2) / 2 - (x2 - x1) * 0.06;
    ctx.quadraticCurveTo(mx, my, x2, y2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // узлы
  for (const n of nodes) {
    const x = tx(n.x), y = ty(n.y), r = radius(n);
    if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
    const fill = n.kind === "aim" ? cssVar("--node-aim")
      : n.kind === "question" ? cssVar("--node-question")
      : n.kind === "source" ? cssVar("--node-source") : cssVar("--node");
    const dim = hover && hover !== n.id && n.id !== hover ? 0.85 : 1;
    ctx.globalAlpha = dim;

    if (n.kind === "aim") {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = fill;
      ctx.shadowColor = fill;
      ctx.shadowBlur = 14 * t.k;
      const s = r * 1.35;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      if (n.kind === "question" || n.kind === "source") {
        ctx.strokeStyle = fill;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fillStyle = cssVar("--map-bg");
        ctx.globalAlpha = dim * 0.9;
        ctx.fill();
      } else {
        ctx.shadowColor = "rgb(233 233 234 / 22%)";
        ctx.shadowBlur = 8 * t.k;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
      if (n.rating > 0 && n.kind === "concept") {
        ctx.globalAlpha = dim;
        ctx.beginPath();
        ctx.arc(x, y, r + 3.5, -Math.PI / 2, -Math.PI / 2 + n.rating * Math.PI * 2);
        ctx.strokeStyle = cssVar("--accent");
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }
  ctx.globalAlpha = 1;

  const fixed = $("#dgLabels").checked;
  drawLabels(fixed ? box : { x: 0, y: 0, w: W, h: H }, fixed);
  window.__map = { box, W, H, k: t.k, labels: drawn };
}

const drawn = [];

function drawLabels(box, fixed) {
  drawn.length = 0;
  const size = fixed ? 12 : 12;
  ctx.font = fixed
    ? `500 ${size}px ${cssVar("--f-body")}`
    : `${size}px ${cssVar("--f-display")}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const maxW = Math.max(96, Math.min(190, box.w * 0.16));
  const budget = labelBudget();
  const rightEdge = box.x + box.w;

  // занятые места: диски и уже поставленные подписи
  const taken = nodes.map((n) => {
    const r = radius(n);
    return { x: tx(n.x), y: ty(n.y), hw: r + 2, hh: r + 2 };
  });
  if (fixed) {
    const legend = $("#legend");
    if (legend.style.display !== "none" && !legend.classList.contains("legend-hidden")) {
      const lr = legend.getBoundingClientRect(), sr = stage.getBoundingClientRect();
      taken.push({ x: lr.left - sr.left + lr.width / 2, y: lr.top - sr.top + lr.height / 2, hw: lr.width / 2 + 6, hh: lr.height / 2 + 6 });
    }
  }

  const order = nodes.slice().sort((a, b) => {
    const pa = (hover === b.id ? 100 : 0) + (b.kind === "aim" ? 50 : 0) + b.degree;
    const pb = (hover === a.id ? 100 : 0) + (a.kind === "aim" ? 50 : 0) + a.degree;
    return pa - pb;
  });

  for (const n of order) {
    const x = tx(n.x), y = ty(n.y), r = radius(n);
    if (x < -60 || x > W + 60 || y < 0 || y > H + 30) continue;
    if (fixed && budget === "aim" && n.kind !== "aim" && hover !== n.id) continue;
    if (fixed && budget === "hubs" && n.kind !== "aim" && n.degree < 3 && hover !== n.id) continue;

    const lines = wrap(fixed ? n.title : n.raw, maxW);
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const lineH = size + 2;
    const blockH = lines.length * lineH;
    const px = fixed ? 6 : 0, py = fixed ? 3 : 0;
    const bw = w + px * 2, bh = blockH + py * 2;

    const clash = (cx, cy) => fixed && taken.some((q) => Math.abs(q.x - cx) < q.hw + bw / 2 + 4 && Math.abs(q.y - cy) < q.hh + bh / 2 + 4);
    /* Кандидатов больше, чем сторон: подпись может уехать далеко от диска и
       остаться связанной с ним выноской. Без дальних мест жадный перебор на
       малом зуме отказывал всем подписям сразу — карта выходила немой. */
    const cands = [
      [x, y + r + bh / 2 + 7], [x, y - r - bh / 2 - 7],
      [x + r + bw / 2 + 8, y], [x - r - bw / 2 - 8, y],
      [x + r * .8 + bw / 2 + 6, y + r * .8 + bh / 2], [x - r * .8 - bw / 2 - 6, y + r * .8 + bh / 2],
      [x + r * .8 + bw / 2 + 6, y - r * .8 - bh / 2], [x - r * .8 - bw / 2 - 6, y - r * .8 - bh / 2],
      [x, y + r * 2.4 + bh / 2], [x, y - r * 2.4 - bh / 2],
      [x + r * 2.4 + bw / 2, y], [x - r * 2.4 - bw / 2, y],
      [x, y + r * 3.6 + bh / 2], [x, y - r * 3.6 - bh / 2],
      [x + r * 3.6 + bw / 2, y], [x - r * 3.6 - bw / 2, y],
      [x + r * 2.6 + bw / 2, y + r * 2.6], [x - r * 2.6 - bw / 2, y + r * 2.6],
      [x + r * 2.6 + bw / 2, y - r * 2.6], [x - r * 2.6 - bw / 2, y - r * 2.6],
    ];
    let pick = null;
    if (!fixed) {
      // «как сейчас»: одна сторона «под диск», без подложки и без учёта панели
      pick = [x, y + r + bh / 2 + 7];
    } else {
      for (const [cx, cy] of cands) {
        const cl = [Math.min(Math.max(cx, box.x + bw / 2 + 10), rightEdge - bw / 2 - 10), cy];
        if (cl[0] - bw / 2 < box.x || cl[0] + bw / 2 > rightEdge) continue;
        if (cl[1] - bh / 2 < box.y || cl[1] + bh / 2 > box.y + box.h) continue;
        if (clash(cl[0], cl[1])) continue;
        pick = cl; break;
      }
    }
    if (!pick) continue;   // нет чистого места → подпись молчит, но не режется

    taken.push({ x: pick[0], y: pick[1], hw: bw / 2, hh: bh / 2 });
    drawn.push({ id: n.id, x: pick[0], y: pick[1], bw, bh, ox: x, oy: y });

    /* подпись далеко от диска без выноски читается как ошибка привязки */
    const dOwner = Math.hypot(pick[0] - x, pick[1] - y);
    if (fixed && dOwner > r + 24) {
      const ux = (pick[0] - x) / dOwner, uy = (pick[1] - y) / dOwner;
      const txEdge = ux !== 0 ? Math.abs(bw / 2 / ux) : Infinity;
      const tyEdge = uy !== 0 ? Math.abs(bh / 2 / uy) : Infinity;
      const tt = Math.min(txEdge, tyEdge, dOwner);
      ctx.strokeStyle = "rgb(233 233 234 / 26%)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + ux * (r + 2), y + uy * (r + 2));
      ctx.lineTo(pick[0] - ux * tt, pick[1] - uy * tt);
      ctx.stroke();
    }

    if (fixed) {
      ctx.fillStyle = "rgb(9 9 10 / 78%)";
      plate(pick[0] - bw / 2, pick[1] - bh / 2, bw, bh);
    }
    ctx.fillStyle = n.kind === "aim" ? cssVar("--accent") : cssVar("--ink");
    ctx.globalAlpha = fixed ? 0.96 : 0.9;
    lines.forEach((l, i) => ctx.fillText(l, pick[0], pick[1] - blockH / 2 + lineH / 2 + i * lineH));
    ctx.globalAlpha = 1;
  }
}

/* ── камера ────────────────────────────────────────────────────────────── */

/* Кадр: вписать нельзя — можно не ниже читаемого размера.
   С открытой панелью видимая область ~500px, всё облако в неё влезает только при
   k≈0.27, где подпись нереальна. Поэтому масштаб имеет нижнюю границу, а когда
   облако всё-таки не влезает, центр берётся не по всему миру, а вокруг цели урока:
   в кадре осмысленная часть карты, остальное — за панорамированием. */
const K_MIN = 0.55, K_MAX = 1.6;

function fit() {
  const box = freeBox();
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const kFit = 0.94 * Math.min(box.w / (maxX - minX + 260), box.h / (maxY - minY + 260));
  const k = Math.min(K_MAX, Math.max(K_MIN, kFit));
  t.k = k;

  let cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  if (k > kFit) {
    // вписали не всё: центрируем вокруг цели и её ближайших узлов
    const aim = byId.get("aim");
    const near = nodes.filter((n) => Math.hypot(n.x - aim.x, n.y - aim.y) < 620);
    cx = near.reduce((sx, n) => sx + n.x, 0) / near.length;
    cy = near.reduce((sy, n) => sy + n.y, 0) / near.length;
  }
  t.x = box.x + box.w / 2 - cx * k;
  t.y = box.y + box.h / 2 - cy * k;
  syncZoom();
  drawMap();
}

function zoomAt(factor, cx = W / 2, cy = H / 2) {
  const k2 = Math.min(2.2, Math.max(0.35, t.k * factor));
  const real = k2 / t.k;
  t.x = cx - (cx - t.x) * real;
  t.y = cy - (cy - t.y) * real;
  t.k = k2;
  syncZoom();
  drawMap();
}

function syncZoom() { $("#dgZoom").value = Math.round(t.k * 100); }
function markTouched() { touched = true; }

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  touched = true;
  const r = canvas.getBoundingClientRect();
  zoomAt(Math.exp(-e.deltaY * 0.0016), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

let drag = null;
canvas.addEventListener("pointerdown", (e) => {
  touched = true;
  drag = { x: e.clientX, y: e.clientY, ox: t.x, oy: t.y };
  canvas.classList.add("dragging");
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (drag) { t.x = drag.ox + (e.clientX - drag.x); t.y = drag.oy + (e.clientY - drag.y); drawMap(); return; }
  const r = canvas.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = 18;
  for (const n of nodes) {
    const d = Math.hypot(tx(n.x) - mx, ty(n.y) - my) - radius(n);
    if (d < bd) { bd = d; best = n.id; }
  }
  if (best !== hover) { hover = best; canvas.style.cursor = best ? "pointer" : "grab"; drawMap(); }
});
canvas.addEventListener("pointerup", () => { drag = null; canvas.classList.remove("dragging"); });
canvas.addEventListener("pointerleave", () => { hover = null; drawMap(); });

$("#zoomIn").addEventListener("click", () => zoomAt(1.25));
$("#zoomOut").addEventListener("click", () => zoomAt(0.8));
$("#zoomFit").addEventListener("click", () => { touched = false; fit(); });
$("#dgZoom").addEventListener("input", (e) => {
  markTouched();
  const k2 = Number(e.target.value) / 100;
  zoomAt(k2 / t.k, freeBox().x + freeBox().w / 2, freeBox().y + freeBox().h / 2);
});

/* ── интерактив шаблона ─────────────────────────────────────────────────── */

$("#legendToggle").addEventListener("click", () => {
  const lg = $("#legend");
  lg.classList.toggle("legend-hidden");
  drawMap();
});
$("#legendHide").addEventListener("click", () => { $("#legend").classList.add("legend-hidden"); drawMap(); });

$$(".fold").forEach((f) => f.addEventListener("click", () => {
  const open = f.getAttribute("aria-expanded") === "true";
  f.setAttribute("aria-expanded", String(!open));
  let body = f.nextElementSibling;
  if (body && body.classList.contains("fold-body")) body.hidden = open;
}));
$$(".fold").forEach((f) => {
  const body = document.createElement("div");
  body.className = "fold-body";
  body.hidden = true;
  body.textContent = f.textContent.includes("Размышление")
    ? "Учитель проверяет, убегает ли значение за пределы рамки, и выбирает между «копия» и «алиас». Дальше — вопрос на предсказание, чтобы зафиксировать инвариант до формулировки."
    : "Следующий шаг: сопоставить три сигнатуры с четырьмя вопросами выбора T или *T и проверить стоимость разыменования.";
  f.after(body);
});

$$(".opt-list").forEach((list) => {
  $$(".opt", list).forEach((opt) => opt.addEventListener("click", () => {
    if (list.dataset.answered === "true") return;
    $$(".opt", list).forEach((o) => o.setAttribute("aria-pressed", String(o === opt)));
  }));
});

$$(".stepper").forEach((g) => $$("button", g).forEach((b) => b.addEventListener("click", () => {
  $$("button", g).forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
})));

$$(".seg").forEach((g) => $$("button", g).forEach((b) => b.addEventListener("click", () => {
  if (b.closest("[data-screen]")) return;
  $$("button", g).forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
})));

$$("[data-row]").forEach((row) => {
  const btn = $(".row-btn", row);
  const detail = $(".row-detail", row);
  const toggle = () => {
    const open = btn.getAttribute("aria-expanded") === "true";
    btn.setAttribute("aria-expanded", String(!open));
    row.setAttribute("aria-expanded", String(!open));
    detail.hidden = open;
  };
  btn.addEventListener("click", toggle);
  row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
});

/* ── линейки колонок ───────────────────────────────────────────────────── */

function drawGuides() {
  const g = $("#guides");
  g.innerHTML = "";
  if (!$("#dgGrid").checked) { g.classList.remove("on"); return; }
  g.classList.add("on");
  const sr = stage.getBoundingClientRect();
  const targets = $$(".measure:not(.measure-wide), .measure-wide").filter((el) => {
    const dock = el.closest(".dock, .page");
    return !dock || !dock.hidden;
  });
  const seen = new Set();
  for (const el of targets) {
    const r = el.getBoundingClientRect();
    if (r.width < 4) continue;
    for (const x of [r.left - sr.left, r.right - sr.left]) {
      const key = Math.round(x);
      if (seen.has(key)) continue;
      seen.add(key);
      const line = document.createElement("div");
      line.className = "g";
      line.style.left = key + "px";
      const label = document.createElement("span");
      label.className = "lbl";
      label.textContent = Math.round(r.width) + "px";
      line.appendChild(label);
      g.appendChild(line);
    }
  }
  const composer = $("#mapComposer .map-composer-inner");
  if (composer && $("#mapComposer").style.display !== "none") {
    const r = composer.getBoundingClientRect();
    for (const x of [r.left - sr.left, r.right - sr.left]) {
      const line = document.createElement("div");
      line.className = "g";
      line.style.left = Math.round(x) + "px";
      line.style.opacity = ".55";
      g.appendChild(line);
    }
  }
}

$("#dgGrid").addEventListener("change", drawGuides);
$("#dgLabels").addEventListener("change", drawMap);
$("#dgAudit").addEventListener("click", () => show(screen === "audit" ? "map" : "audit"));

/* ── старт ─────────────────────────────────────────────────────────────── */

addEventListener("resize", () => { resize(); fit(); drawGuides(); });
resize();
show("lesson");
fit();

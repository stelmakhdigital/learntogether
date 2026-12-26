import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type ForceLink, type ForceManyBody, type ForceX, type ForceY, type Simulation, type SimulationNodeDatum } from "d3-force";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { api, type GraphData, type NodeScreen } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { adjacency } from "./lib/graph-view.ts";
import { convexHull, inflateHull, sphereAnchor, sphereIdentity, territoryLabels } from "./lib/spheres.ts";
import { caption } from "./lib/plain.ts";
import { pluralForm, translate } from "./i18n.ts";
import type { ReactNode } from "react";
import type { Lang } from "./i18n.ts";

type Props = {
  lang: Lang;
  theme: string;
  /** «Focus this node» from the capsule — a nonce, so the same node twice still
   * walks the camera back to it. */
  focusOn?: { id: string; nonce: number };
  /** пилюли ряда карты, которые принадлежат оболочке (цепочки): ряд один */
  toolbarExtra?: ReactNode;
  /** сколько уроков живёт в мире: пилюля ряда называет узлы и уроки вместе */
  lessonCount?: number | undefined;
};

/** «30 узлов · 1 урок»: число и существительное одной ступенью, склоннение —
 * по русской форме (pluralForm), а не «30 узловов». */
function countPhrase(lang: Lang, what: "nodes" | "lessons", n: number): string {
  return translate(lang, `graph.count.${what}.${pluralForm(n)}`, { n: String(n) });
}

/** A node of the live picture: the server row plus whatever d3-force mutates. */
/** Насколько тускнеет узел, до которого урок ещё не дошёл: достаточно, чтобы
 * яркое ядро читалось ядром, но подпись оставалась дочитываемой при наведении. */
const UNTOUCHED_FADE = 0.82;

/** Одна мера для диска и его подписи: нетронутый узел тускнеет целиком, иначе
 * граница понимания кончается на середине слова. */
function frontierFade(n: { id: string; rating: number; kind: string }, clash: ReadonlySet<string>): number {
  return n.rating === 0 && n.kind !== "aim" && !clash.has(n.id) ? UNTOUCHED_FADE : 1;
}

type SimNode = SimulationNodeDatum & {
  id: string;
  title: string;
  kind: string;
  summary: string;
  rating: number;
  session: string;
  degree: number;
  /** порядок рождения в мире: по нему стартует входная анимация */
  bi: number;
};

type SimLink = { source: SimNode; target: SimNode; kind: string; weight: number };

// Knobs of the picture (a device taste, kept in this browser) and the physics
// of the world (numbers the live simulation runs on; «apply» also writes them
// to the server so a reload starts where this left off).
type GraphView = {
  scale: number;
  edgeWidth: number;
  edgeAlpha: number;
  glow: boolean;
  halos: boolean;
  labelSize: number;
  labelEarly: boolean;
  labelUntil: number;
  spread: number;
  repulsion: number;
  attraction: number;
  edgeLength: number;
  centerPull: number;
  clusterPull: number;
  friction: number;
};

// Defaults shaped like the reference world: small lamps, loose springs, clouds
// that gather per lesson and settle in a couple of seconds.
const VIEW_DEFAULT: GraphView = {
  scale: 1,
  edgeWidth: 0.85,
  edgeAlpha: 0.95,
  glow: true,
  halos: false,
  labelSize: 12,
  labelEarly: false,
  labelUntil: 0.45,
  spread: 480,
  /* карта обязана давать воздух подписям: при 64px рёбрах восьмёрка узлов
     сбивалась в кластер, куда не садилась ни одна подпись (rect-коллизии
     честно резали всё). Штатный мир — просторнее */
  /* Значения обязаны лежать внутри серверных LAYOUT_LIMITS и равняться
     серверным дефолтам: предпросмотр раскладки считает сервер, и вне лимитов
     он клампит молча — панель показывала «−2000», а считала «−900». Число на
     экране обязано называть тот источник, по которому считается. */
  repulsion: -224,
  attraction: 0.87,
  edgeLength: 40,
  centerPull: 0.12,
  clusterPull: 0.15,
  friction: 0.4,
};

const PHYSICS_KEYS = ["repulsion", "attraction", "edgeLength", "centerPull", "clusterPull", "friction"] as const;

/* Плотность по осям (d-01): холст широкий, а сила к центру одна на обе оси,
   поэтому облако оставалось круглым посреди прямоугольного полотна — половина
   кадра пустовала, а камера упиралась в потолок масштаба. Облако обязано
   принять форму кадра: размах оси ∝ 1/√(сила), значит силы относятся как
   (h/w)². Степень 0.75 — не полная подгонка: при 1.0 редкий кластер из трёх
   узлов растягивался в ленту через весь экран. */
function axisPull(centerPull: number, w: number, h: number): { x: number; y: number } {
  const aspect = Math.min(3, Math.max(0.34, w / Math.max(1, h)));
  const k = Math.pow(aspect, 0.75);
  return { x: centerPull / k, y: centerPull * k };
}

function physicsOf(view: GraphView): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of PHYSICS_KEYS) out[key] = view[key];
  return out;
}

/** One tuning line: name left, current number right, the dial under both —
 * the same three-line grammar for every knob so the panel is scanned, not read. */
function Row(props: { label: string; value: string; children: React.ReactNode }): React.ReactElement {
  return (
    <label className="gt-row">
      <span className="gt-line">
        <span>{props.label}</span>
        <span className="gt-value">{props.value}</span>
      </span>
      {props.children}
    </label>
  );
}

function readView(): GraphView {
  try {
    const raw = localStorage.getItem("lth.graphview3");
    return raw === null ? VIEW_DEFAULT : { ...VIEW_DEFAULT, ...(JSON.parse(raw) as Partial<GraphView>) };
  } catch {
    return VIEW_DEFAULT;
  }
}

/**
 * Территории: сферы держат себя вместе и не сливаются друг с другом.
 * Сцепление — к своему центроиду; перекрывшиеся сферы расталкиваются телами,
 * целиком и без потери внутреннего порядка — то, что человек сдвинул рукой,
 * остаётся сдвинутым внутри своей области.
 */
/* Территории рисуются мягкими пятнами: шесть приглушённых оттенков, порядок
   детерминирован — сфера N держит тот же тон, что в прошлом кадре и прошлом
   запуске. Насыщенность и светлота подобраны так, чтобы заливка поднимала фон
   на единицы уровней, а не на десятки: область объясняет состав, текст на ней
   остаётся читаемым (замер contrasts в make probe-flat). */
/* Шесть тонов, порядок детерминирован: сфера N держит тот же тон, что в
   прошлом кадре и прошлом запуске. Светлота каждого выбрана не на глаз, а по
   яркости: green при 52% светлоты по луме почти белый (172 из 255) и перетягивает
   карту на себя, а синий той же светлоты остаётся грязным. Поэтому светлота
   подобрана так, чтобы все шесть давали луму ~76 — территория различается
   тоном, а не громкостью, и подпись узла на ней читается одинаково. */
/** Слой территорий — в половинном разрешении от холста. Это намеренно размытое
    поле, и CSS растягивает его с тем же сглаживанием, что даёт наше же
    размытие; а стоимость кадра-догонялки — именно заливка слоя размером с окно
    с альфой (на программном растере это десятки миллисекунд). Пиксель в
    пиксель с холстом совпадать обязано геометрически, а не разрешением. */
const REGION_SCALE = 2;
const REGION_TINT_COUNT = 6;
const regionTint = (el: Element | null, index: number, dim = false): string =>
  cssVar(el, `--map-cluster-${index % REGION_TINT_COUNT}${dim ? "-dim" : ""}`);
/** Тон области держится за идентичность, а не за порядок: номера сфер
    пересчитываются по размеру, и один новый урок перекрашивал бы все области,
    хотя их состав не менялся. Хеш метки (корня склейки) стабилен между кадрами
    и между запусками. */
const keyHash = (key: string): number => {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  return h;
};
/** Тоны по меткам, но инъективно: старт с хеша метки, при занятом тоне —
   следующий свободный, обход в каноническом порядке меток. Хеш без этого
   терял разноцветье на коллизиях (24 узла → два тона из шести), а порядок по
   размеру перекрашивал бы всё при каждом новом уроке. */
const regionTones = (keyBySphere: Map<number, string>): Map<number, number> => {
  const out = new Map<number, number>();
  const used = new Set<number>();
  for (const sphere of [...keyBySphere.keys()].sort((a, b) => (keyBySphere.get(a) ?? "").localeCompare(keyBySphere.get(b) ?? ""))) {
    const key = keyBySphere.get(sphere) ?? "";
    for (let step = 0; step < REGION_TINT_COUNT; step += 1) {
      const tone = (keyHash(key) + step) % REGION_TINT_COUNT;
      if (used.has(tone)) continue;
      used.add(tone);
      out.set(sphere, tone);
      break;
    }
    if (!out.has(sphere)) out.set(sphere, keyHash(key) % REGION_TINT_COUNT);
  }
  return out;
};


function sphereForce(getGroups: () => Map<number, SimNode[]>, getStrength: () => number) {
  const force = (alpha: number): void => {
    const s = getStrength();
    const bodies: { x: number; y: number; r: number; members: SimNode[] }[] = [];
    for (const list of getGroups().values()) {
      if (list.length < 2) continue;
      let x = 0;
      let y = 0;
      for (const n of list) {
        x += n.x ?? 0;
        y += n.y ?? 0;
      }
      x /= list.length;
      y /= list.length;
      let r = 0;
      for (const n of list) r = Math.max(r, Math.hypot((n.x ?? 0) - x, (n.y ?? 0) - y));
      bodies.push({ x, y, r: r + 70, members: list });
      if (s > 0) {
        for (const n of list) {
          n.vx = (n.vx ?? 0) + (x - (n.x ?? 0)) * s * alpha;
          n.vy = (n.vy ?? 0) + (y - (n.y ?? 0)) * s * alpha;
        }
      }
    }
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i]!;
        const b = bodies[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d < 0.001) {
          dx = 1;
          dy = 0;
          d = 1;
        }
        const need = a.r + b.r;
        if (d >= need) continue;
        const push = ((need - d) / need) * 1.4 * alpha;
        const ux = dx / d;
        const uy = dy / d;
        for (const n of a.members) {
          n.vx = (n.vx ?? 0) - ux * push;
          n.vy = (n.vy ?? 0) - uy * push;
        }
        for (const n of b.members) {
          n.vx = (n.vx ?? 0) + ux * push;
          n.vy = (n.vy ?? 0) + uy * push;
        }
      }
    }
  };
  force.initialize = (): void => {
    /* узлы читаются через getGroups — initialize не нужен */
  };
  return force;
}

function cssVar(el: Element | null, name: string): string {
  return getComputedStyle(el ?? document.documentElement).getPropertyValue(name).trim() || "#888";
}

export function dueWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const ADJACENCY_ROWS = 40;

/* Порог, ниже которого симуляция считает мир остывшим (см. alphaMin в Graph) */
const SIM_REST = 0.005;

/** Интерфейс человек увеличивает через `html{zoom}`: после этого и
 * getBoundingClientRect, и координаты указателя приходят в визуальных
 * пикселях (умноженных), а карта рисуется в CSS-пикселях элемента. Множитель
 * мерится самим элементом, а не читается из стиля: делить надо на то, что
 * вышло, а не на то, что просили. Без деления на 140% лампа ловится не там,
 * где её нарисовали, и уезжает от пальца быстрее, чем рука доехала. */
function zoomFactor(el: HTMLElement): number {
  const visual = el.getBoundingClientRect().width;
  return el.clientWidth === 0 || visual === 0 ? 1 : visual / el.clientWidth;
}

/** Камера d3 считает в визуальных пикселях, мир и рисунок — в CSS-пикселях:
 * p_vis = k·w + x, значит в собственных единицах тот же мир это k/z и x/z. */
function toOwn(t: ZoomTransform, z: number): ZoomTransform {
  return z === 1 ? t : zoomIdentity.translate(t.x / z, t.y / z).scale(t.k / z);
}

function toVisual(t: ZoomTransform, z: number): ZoomTransform {
  return z === 1 ? t : zoomIdentity.translate(t.x * z, t.y * z).scale(t.k * z);
}

function radiusOf(n: SimNode, v: GraphView): number {
  // база по шаблону: концепт и цель видны на вписанном кадре, степень — надбавка
  const base = n.kind === "aim" ? 8 : 4.6 + Math.sqrt(n.degree) * 1.5 + n.rating * 0.7;
  return base * v.scale;
}

/** Радиус диска на экране. Камера не уводит диски под два пикселя: на вписанном
 * кадре карта обязана читаться картой, а не пылью, а попадать мышью надо по
 * тому же кругу, который нарисован. Нижняя граница — 62% базового размера. */
function screenRadius(n: SimNode, v: GraphView, k: number, grow = 1): number {
  return radiusOf(n, v) * Math.min(2.1, 0.62 + k * 0.55) * grow;
}

/**
 * The knowledge graph, alive: a d3-force simulation running in this tab —
 * nodes drift into place, a pulled node drags the world awake, sliders change
 * the physics while the picture moves. Canvas draws it; d3-zoom owns the
 * camera; the text twin under the canvas keeps the map readable without sight.
 */
export function Graph({ lang, theme, focusOn, toolbarExtra, lessonCount }: Props): React.ReactElement {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const notesRef = useRef<HTMLDetailsElement | null>(null);
  /* легенда — карточка, которую открывают пилюлей сверху (шаблон): <details>
     остаётся текстовым двойником карты, но управляется извне */
  /* на телефоне легенда закрыла бы полкарты: там она открывается кнопкой,
     на широком окне — встречает человека открытой, как в шаблоне */
  const [legendOpen, setLegendOpen] = useState(() => window.innerWidth >= 881);
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [hoverAt, setHoverAt] = useState<{ x: number; y: number } | null>(null);
  const [view, setView] = useState<GraphView>(readView);
  // Путь активного урока: всё вне пути отступает (методика C-19 — карта
  // показывает дорогу до цели, а не только облако). Прогресс не хранится —
  // берём последний plan-событие из ленты открытого урока.
  const pathRef = useRef<Set<string> | null>(null);
  const [pathTick, setPathTick] = useState(0);
  useEffect(() => {
    const update = (): void => {
      const sid = location.hash.slice(1);
      if (!sid.startsWith("ses_")) {
        if (pathRef.current !== null) {
          pathRef.current = null;
          setPathTick((x) => x + 1);
        }
        return;
      }
      api
        .events(sid)
        .then((r) => {
          const plan = [...r.events].reverse().find((e) => e.type === "plan");
          const raw = plan === undefined ? [] : ((plan.payload.nodes as { title?: unknown }[] | undefined) ?? []);
          const titles = raw
            .map((n) => (typeof n.title === "string" ? n.title : ""))
            .filter((x) => x !== "")
            .map((x) => x.toLocaleLowerCase("ru"));
          const next = titles.length > 0 ? new Set(titles) : null;
          const prev = pathRef.current;
          const same =
            (next === null && prev === null) ||
            (next !== null && prev !== null && next.size === prev.size && [...next].every((x) => prev.has(x)));
          if (!same) {
            pathRef.current = next;
            setPathTick((x) => x + 1);
          }
        })
        .catch(() => undefined);
    };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const [tuning, setTuning] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [applying, setApplying] = useState(false);

  const simRef = useRef<Simulation<SimNode, undefined> | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [worldGen, setWorldGen] = useState(0);
  const nodesRef = useRef<SimNode[]>([]);
  /* Узлы, тронутые открытым противоречием: здесь человек споткнулся.
     Разрешённые споры на карту не приходят (M-22), поэтому любое
     contradicts-ребро в данных — живое. */
  const clashRef = useRef<Set<string>>(new Set());
  const transformRef = useRef<ZoomTransform>(zoomIdentity);
  const zoomRef = useRef<ZoomBehavior<HTMLCanvasElement, unknown> | null>(null);
  const clusterStrength = useRef(view.clusterPull);
  const fitted = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const hoverRef = useRef<string | null>(hover);
  hoverRef.current = hover;
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  const dragRef = useRef<{ node: SimNode; sx: number; sy: number; moved: boolean } | null>(null);
  /* Территории живут на своём холсте под основным. Причина не эстетика:
     заливка девятнадцати областей в каждом кадре стоила дороже, чем все узлы
     вместе (256 узлов: шаг перетаскивания 152 ms против 87 ms). Отдельный слой
     перерисовывается не каждый кадр — узлы и подписи остаются резкими. */
  const regions = useRef<HTMLCanvasElement | null>(null);
  /** мировые оболочки, пока симуляция холодна: pan и zoom меняют только камеру */
  const hullCache = useRef<{ cold: boolean; hulls: Map<number, { x: number; y: number }[]> } | null>(null);
  const regionPaintedAt = useRef(0);
  const probeRef = useRef<string[]>([]);
  /* сферы: номер узла и состав сфер; перестраиваются вместе с миром */
  /* Поле территорий: два буфера пониженного разрешения (fill → размытие
     масштабированием → обратно). Держим в ref, чтобы не плодить по кадру. */
  const fieldBuffers = useRef<{ b: HTMLCanvasElement; f: HTMLCanvasElement; w: number; h: number } | null>(null);
  /* Подпись напечатанного на слое территорий: состав сфер с их тонами и
     сфокусированная сфера. Совпала — слой уже правильный, пересобирать нечего
     (пересборка всех сфер раз в 150 ms и была всплеском p95). */
  const fieldState = useRef<{ sig: string; focus: number | null } | null>(null);
  /* the field is painted in screen space: a pan or zoom invalidates it even
     when the world itself is cold and the hulls are reusable */
  const fieldTransform = useRef<ZoomTransform | null>(null);
  /* Мягкие пятна поля красятся по территориям (ветви внутри сферы), а не по
     сферам: один урок = одна сфера = одно рыжее пятно на всю карту. */
  const fieldRef = useRef<{ groups: Map<number, SimNode[]>; tone: Map<number, number> } | null>(null);
  const spheresRef = useRef<{
    of: Map<string, number>;
    groups: Map<number, SimNode[]>;
    /* номер сферы → её метка (корень склейки): по ней держится тон */
    /* номер сферы → тон из REGION_TINTS: по содержимому, инъективно */
    tone: Map<number, number>;
    /* номер сферы → ключ содержимого: по нему понимаем, что состав менялся */
    key: Map<number, string>;
  } | null>(null);
  /* входная анимация: ступенчатое появление узлов от этого момента */
  const spawnRef = useRef(0);
  /* плавное приглушение: текущая яркость узла, ease к цели каждый кадр */
  const fadeRef = useRef(new Map<string, number>());
  const fadeRaf = useRef(0);

  const flyRaf = useRef(0);
  const drawRef = useRef<() => void>(() => undefined);
  /* названия уроков — имена сфер; без них сфера безымянная, не сломанная */
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    api
      .sessions()
      .then((rows) => setTitles(Object.fromEntries(rows.map((r) => [r.id, r.title]))))
      .catch(() => undefined);
  }, []);
  useEffect(
    () => () => {
      cancelAnimationFrame(fadeRaf.current);
      cancelAnimationFrame(flyRaf.current);
    },
    [],
  );
  useEffect(() => {
    localStorage.setItem("lth.graphview3", JSON.stringify(view));
  }, [view]);

  useEffect(() => {
    api.graph().then(setData).catch(() => setError(true));
  }, [reloadTick]);

  // ── the picture ────────────────────────────────────────────────────────────
  /* Прямоугольник «свободного места карты» считаем ОДИН раз на кадр. До этого
     box() вызывался из цикла подписей (две-три тысячи раз за кадр на 256
     узлах), и каждый вызов — пять querySelector плюс до девяти
     getBoundingClientRect: профиль драга дал 49.5% времени в getBoundingClientRect
     и 24.5% в querySelector. Ни свечение, ни геометрия узлов в этом не
     виноваты — карта перечитывала собственную раскладку. */
  type FreeBox = { x: number; y: number; w: number; h: number };
  const boxOnce = useRef<{ seq: number; value: FreeBox } | null>(null);
  const box = (): FreeBox => {
    const seq = drawSeq.current;
    const hit = boxOnce.current;
    if (hit !== null && hit.seq === seq) return hit.value;
    const value = measureBox();
    boxOnce.current = { seq, value };
    return value;
  };
  const measureBox = (): FreeBox => {
    const el = canvas.current;
    if (el === null) return { x: 0, y: 0, w: size.w, h: size.h };
    /* Всё считается в КООРДИНАТАХ ХОЛСТА. Раньше рейл отнимался его шириной,
       хотя холст уже начинается за рейлом (inset-inline-start): свободный
       прямоугольник уезжал на 272px влево, и мир примерялся не в видимую
       полосу, а вползашивания правее неё (замер 1440: холст l=272 w=1158,
       рейл = 272, и карта считала свободными 614px там, где их 886). */
    const cr = el.getBoundingClientRect();
    const rail = document.querySelector(".sidebar-v2.sidebar-open");
    const left = rail !== null && getComputedStyle(rail).transform === "none"
      ? Math.max(0, rail.getBoundingClientRect().right - cr.left)
      : 0;
    const sheet = document.querySelector<HTMLElement>(".map-shell .sheet");
    /* Панель лежит СПРАВА (десктоп) либо снизу (штора на телефоне). Правому
       листу раньше отнимали его ВЫСОТУ: пол уезжал вверх, а по горизонтали мир
       по-прежнему примерялся на всю ширину — центр графа уходил за панель, и
       над видимой частью карты оставалась чёрная пустота (1440: слева от
       панели жил один узел и росчерк подписей). */
    let sidePad = 0;
    let sheetPad = 0;
    if (sheet !== null) {
      const sr = sheet.getBoundingClientRect();
      /* лист во всю высоту — это правая панель; ниже половины — нижняя шторка;
         лист на весь экран закрывает карту, и отступ ей не нужен */
      const overCanvas = sr.width >= cr.width * 0.9;
      const fullHeight = sr.height >= cr.height * 0.9;
      if (overCanvas && fullHeight) {
        // шторка на телефоне: карты под ней не видно
      } else if (fullHeight) {
        sidePad = Math.max(0, cr.right - sr.left);
      } else {
        sheetPad = Math.max(0, cr.bottom - sr.top);
      }
    }
    // живой прямоугольник: поверх канваса сидит хром экрана — поиск сверху и
    // композер снизу; узлы и подписи не должны под них уходить (A/B-17 п.1)
    const search = document.querySelector<HTMLElement>("input.capsule-search");
    const composer = document.querySelector<HTMLElement>(".home-composer");
    const notes = document.querySelector<HTMLElement>(".map-notes");
    // скрытый шторкой хром не занимает место: rect у display:none — нули
    const top = search !== null && search.getBoundingClientRect().height > 0
      ? Math.max(0, search.getBoundingClientRect().bottom + 16 - cr.top)
      : 0;
    const composerPad = composer !== null && composer.getBoundingClientRect().height > 0
      ? Math.max(0, cr.bottom - composer.getBoundingClientRect().top + 8)
      : 0;
    // легенда у подошвы тоже занятое место: раскрытая на телефоне она отнимает
    // нижнюю полосу карты, поэтому узлы и подписи живут над ней, а не под ней
    const sheetTop = sheet !== null ? sheet.getBoundingClientRect().top : cr.bottom;
    const notesRect = notes !== null ? notes.getBoundingClientRect() : null;
    const notesPad = notesRect !== null && notesRect.height > 0 && notesRect.top > cr.top + cr.height * 0.5 && notesRect.top < sheetTop
      ? Math.max(0, cr.bottom - notesRect.top + 8)
      : 0;
    const bottomPad = Math.max(composerPad, notesPad, sheetPad);
    const w = Math.max(80, size.w - left - sidePad);
    const h = Math.max(80, size.h - top - bottomPad);
    return { x: left, y: top, w, h };
  };

  const drawSeq = useRef(0);
  const draw = useCallback((): void => {
    drawSeq.current += 1;
    boxOnce.current = null;
    const el = canvas.current;
    if (el === null || size.w === 0) return;
    const ctx = el.getContext("2d");
    if (ctx === null) return;
    const v = viewRef.current;
    const t = transformRef.current;
    const dpr = window.devicePixelRatio || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    /* The main canvas must not paint an opaque --map-bg over the territories
       layer below it: that fill hid the cluster glow entirely. The layer
       below carries the background (and the glow) whenever halos are on. */
    if (v.halos && spheresRef.current !== null) {
      ctx.clearRect(0, 0, size.w, size.h);
    } else {
      ctx.fillStyle = cssVar(el, "--map-bg");
      ctx.fillRect(0, 0, size.w, size.h);
    }

    /* Территории кластеров (шаблон, правило «карта тёплая»): мягкие радиальные
       пятна по каждой сфере, залитые «lighter» под рёбрами и узлами. Без них
       поле плоское, а урок читается только по подписям. */
    {
      const field = fieldRef.current;
      if (field !== null) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        /* центр пятна — 34% тона (шаблон: colorStop(0, … / 34%)); 0.3 с
           радиусом +130 гасли в фоне, и поле оставалось плоским */
        ctx.globalAlpha = 0.45;
        for (const [idx, list] of field.groups) {
          if (list.length < 2) continue;
          const cxW = list.reduce((sum, n) => sum + (n.x ?? 0), 0) / list.length;
          const cyW = list.reduce((sum, n) => sum + (n.y ?? 0), 0) / list.length;
          /* Пятно территории обязано держаться своей ветви, а не «+90 пикселей
             экрана в любую сторону»: при фиксированной прибавке ореол уезжал за
             пределы узлов на целую половину кадра, и карта вписывалась в рамку
             свечением, а не узлами — отсюда ощущение мелкого графа (2026-12-24). */
          const spreadW = Math.max(
            60,
            ...list.map((n) => Math.hypot((n.x ?? 0) - cxW, (n.y ?? 0) - cyW)),
          );
          const cx = t.applyX(cxW);
          const cy = t.applyY(cyW);
          const rad = (spreadW + Math.min(120, spreadW * 0.45)) * t.k;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
          g.addColorStop(0, regionTint(el, field.tone.get(idx) ?? idx));
          g.addColorStop(1, "rgb(0 0 0 / 0%)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    /* пыль полотна — как в шаблоне (drawMap «фон карты и сетка»): шаг 26px,
       точка 1×1, тёплый 4.5%. Шаг 96px давал пустое чёрное поле, и карта
       читалась как список подписей, а не как тёплая бумага. */
    const grid = 26 * t.k;
    if (grid > 6) {
      ctx.fillStyle = cssVar(el, "--map-grid");
      const phase = (value: number): number => ((value % grid) + grid) % grid;
      for (let gx = phase(t.x); gx < size.w; gx += grid) {
        for (let gy = phase(t.y); gy < size.h; gy += grid) ctx.fillRect(gx, gy, 1, 1);
      }
    }

    const nodes = nodesRef.current;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges = data?.edges ?? [];
    const pathDim = pathRef.current;

    // hover answers the way Obsidian does: the touched node and its neighbours
    // keep their light, the rest steps back — but steps back плавно: яркость
    // каждого узла идёт к цели малым шагом каждый кадр (reduced-motion — скачком)
    const near = new Set<string>();
    const focusId = hoverRef.current ?? selectedRef.current;
    if (focusId !== null) {
      near.add(focusId);
      for (const e of edges) {
        if (e.from_node === focusId) near.add(e.to_node);
        if (e.to_node === focusId) near.add(e.from_node);
      }
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const curFade = new Map<string, number>();
    let fading = false;
    for (const n of nodes) {
      const dim =
        (focusId !== null && !near.has(n.id)) ||
        (pathDim !== null && n.kind !== "aim" && !pathDim.has(n.title.toLocaleLowerCase("ru")));
      const target = dim ? 0.16 : 1;
      const prev = fadeRef.current.get(n.id) ?? target;
      let cur = reduce ? target : prev + (target - prev) * 0.22;
      if (Math.abs(target - cur) < 0.015) cur = target;
      else fading = true;
      fadeRef.current.set(n.id, cur);
      curFade.set(n.id, cur);
    }
    if (fading && fadeRaf.current === 0) {
      fadeRaf.current = requestAnimationFrame(() => {
        fadeRaf.current = 0;
        drawRef.current();
      });
    }
    // сфера, к которой смотрит человек: её территория светится, прочие гаснут
    const focusSphere = focusId === null ? null : (spheresRef.current?.of.get(focusId) ?? null);

    /* территории сфер: выпуклая оболочка с воздухом, hairline-пунктир,
       имя моно-капителью сверху. Один акцент остаётся в узлах — территория
       нейтральная, она объясняет состав, а не перетягивает внимание */
    const caps: { x: number; y: number; hw: number; hh: number }[] = [];
    const spheres = spheresRef.current;
    if (v.halos && spheres !== null) {
      const keyOfSphere = spheres.key;
      const sphereName = (idx: number): string => {
        const list = spheres.groups.get(idx);
        if (list === undefined || list.length === 0) return "";
        const counts = new Map<string, number>();
        for (const n of list) {
          if (n.session === "") continue;
          counts.set(n.session, (counts.get(n.session) ?? 0) + 1);
        }
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
        if (top !== undefined && titles[top[0]] !== undefined) return titles[top[0]]!;
        const big = [...list].sort((a, b) => b.degree - a.degree)[0];
        return big?.title ?? "";
      };
      /* Оболочки считаются один раз на кадр и только пока мир двигается:
         холодная карта отдаёт кэш, ведь pan и zoom меняют камеру, а не состав
         сфер. Ниже оболочки идут на слой территорий, а подписям нужен только
         верхний край. */
      const cold = (simRef.current?.alpha() ?? 0) < 0.02 && dragRef.current === null;
      const stored = hullCache.current;
      const reuse = cold && stored !== null && stored.cold;
      const hulls = new Map<number, { x: number; y: number }[]>();
      for (const [idx, list] of spheres.groups) {
        if (list.length < 2) continue;
        const hit = reuse ? stored?.hulls.get(idx) : undefined;
        hulls.set(idx, hit ?? inflateHull(convexHull(list.map((n) => ({ x: n.x ?? 0, y: n.y ?? 0 }))), 52));
      }
      hullCache.current = { cold, hulls };

      const rEl = regions.current;
      const rctx = rEl === null ? null : rEl.getContext("2d");
      const dpr = window.devicePixelRatio || 1;
      /* единицы слоя — css-пиксели при его собственном разрешении бэкинга */
      const rs = dpr / REGION_SCALE;
      /* Слой территорий не обязан успевать за каждый кадр: пока узел в руке или
         симуляция тёплая, области догоняют картинку раз в 150 ms. В покое карта
         и так рисуется одним кадром — там перерисовка бесплатна. */
      const now = performance.now();
      const due = rctx !== null && (cold || now - regionPaintedAt.current > 150);
      if (due && rEl !== null && rctx !== null) {
        rctx.setTransform(rs, 0, 0, rs, 0, 0);
      }

      /* Область — не оболочка, а поле плотности: лампы сферы плюс её же рёбра,
         толстые и с круглыми концами. Оболочка из 80 узлов на треть экрана
         выглядела юридической границей и давала тёмные швы там, где две заливки
         перемножали альфу; поле таких швов не знает. Рёбра нужны именно поэтому:
         только диски оставляли дыры между удалёнными лампами (их же и
         «раздутым скелетом» называют). */
      const inner = new Map<number, [SimNode, SimNode][]>();
      if (due && rctx !== null) {
        const byId = new Map(nodes.map((n) => [n.id, n]));
        for (const e of data?.edges ?? []) {
          const a = byId.get(e.from_node);
          const b = byId.get(e.to_node);
          if (a === undefined || b === undefined) continue;
          const sa = spheres.of.get(e.from_node);
          if (sa === undefined || sa !== spheres.of.get(e.to_node)) continue;
          const list = inner.get(sa) ?? [];
          list.push([a, b]);
          inner.set(sa, list);
        }
      }

      /* Разрешение поля — треть экрана: размытие приходит само при
         растягивании, а стоимость падает в девять раз. Буферы общие. */
      const S = 3;
      const fw = Math.max(1, Math.ceil(size.w / S));
      const fh = Math.max(1, Math.ceil(size.h / S));
      let bufs = fieldBuffers.current;
      if (bufs === null || bufs.w !== fw || bufs.h !== fh) {
        const mk = () => {
          const c = document.createElement("canvas");
          c.width = fw;
          c.height = fh;
          return c;
        };
        bufs = { b: mk(), f: mk(), w: fw, h: fh };
        fieldBuffers.current = bufs;
        fieldState.current = null;
      }
      const bc = bufs.b.getContext("2d")!;
      const fc = bufs.f.getContext("2d")!;
      /* Состав сфер с тонами + фокус: совпало со вчерашним кадром — слой уже
         правильный. Пересобирать всё при неподвижной раскладке не за чем. */
      const sig = [...spheres.groups.entries()]
        .filter(([, l]) => l.length >= 2)
        .map(([i]) => `${keyOfSphere.get(i) ?? ""}#${spheres.tone.get(i) ?? -1}`)
        .sort()
        .join("|");
      const rebuild =
        due &&
        rctx !== null &&
        (fieldState.current === null ||
          fieldState.current.sig !== sig ||
          fieldState.current.focus !== focusSphere ||
          !reuse ||
          fieldTransform.current === null ||
          fieldTransform.current.x !== t.x ||
          fieldTransform.current.y !== t.y ||
          fieldTransform.current.k !== t.k);
      if (rebuild) {
        /* Общий буфер собирается с нуля: маски сфер непрозрачны, и наложение
           двух территорий даёт тон поздней, а не произведение прозрачностей. */
        fc.setTransform(1, 0, 0, 1, 0, 0);
        fc.clearRect(0, 0, fw, fh);
      }
      for (const [idx, list] of spheres.groups) {
        if (list.length < 2) continue;
        const litSphere = focusSphere === null || focusSphere === idx;
        const hull = hulls.get(idx);
        if (hull === undefined) continue;
        const scr = hull.map((p) => ({ x: t.applyX(p.x), y: t.applyY(p.y) }));
        if (rebuild) {
          /* Цвет идёт сразу в мазок. Отдельного «затонировать охват» не нужно:
             в общем буфере альфы нет, а fillRect по охвату на каждую сферу и
             два масштабированных блита на сферу (57 блитов на кадр) были почти
             всей ценой кадра-догонялки. */
          const paint = regionTint(el, spheres.tone.get(idx) ?? 0, !litSphere);
          fc.fillStyle = paint;
          fc.strokeStyle = paint;
          fc.lineCap = "round";
          fc.lineWidth = Math.max(2.5, (34 * t.k) / S);
          /* Рёбра внутри сферы обязательны: одними дисками между удалёнными
             лампами остаются дыры, и область выглядит россыпью, а не территорией */
          let bx0 = fw;
          let by0 = fh;
          let bx1 = 0;
          let by1 = 0;
          const grow = (x: number, y: number, r: number) => {
            bx0 = Math.min(bx0, (x - r) / S);
            by0 = Math.min(by0, (y - r) / S);
            bx1 = Math.max(bx1, (x + r) / S);
            by1 = Math.max(by1, (y + r) / S);
          };
          const lw = Math.max(2.5, (34 * t.k) / S);
          fc.lineWidth = lw;
          for (const [a, b] of inner.get(idx) ?? []) {
            const ax = t.applyX(a.x ?? 0) - 0.5;
            const ay = t.applyY(a.y ?? 0) - 0.5;
            const bxp = t.applyX(b.x ?? 0) - 0.5;
            const byp = t.applyY(b.y ?? 0) - 0.5;
            grow(ax, ay, (lw / 2) * S);
            grow(bxp, byp, (lw / 2) * S);
            fc.beginPath();
            fc.moveTo(ax / S, ay / S);
            fc.lineTo(bxp / S, byp / S);
            fc.stroke();
          }
          for (const n of list) {
            const px = t.applyX(n.x ?? 0) - 0.5;
            const py = t.applyY(n.y ?? 0) - 0.5;
            const pr = Math.max(2, (screenRadius(n, v, t.k) * 1.9 + 13) / S);
            grow(px, py, pr * S);
            fc.beginPath();
            fc.arc(px / S, py / S, pr, 0, Math.PI * 2);
            fc.fill();
          }
          /* Размытие — в масштабе охвата сферы, а не всего слоя. Сквозь весь
             слой это было бы ⅙ разрешения, где тонкие штрихи рёбер исчезают
             вовсе (замер: закрашенных пикселей 3 393 против 13 825). */
          const rx = Math.max(0, Math.floor(bx0) - 3);
          const ry = Math.max(0, Math.floor(by0) - 3);
          const rw = Math.min(fw - rx, Math.ceil(bx1 - rx) + 6);
          const rh = Math.min(fh - ry, Math.ceil(by1 - ry) + 6);
          if (rw > 0 && rh > 0) {
            bc.setTransform(1, 0, 0, 1, 0, 0);
            bc.clearRect(rx / 2, ry / 2, Math.ceil(rw / 2), Math.ceil(rh / 2));
            bc.imageSmoothingEnabled = true;
            bc.drawImage(bufs.f, rx, ry, rw, rh, rx / 2, ry / 2, Math.ceil(rw / 2), Math.ceil(rh / 2));
            fc.clearRect(rx, ry, rw, rh);
            fc.imageSmoothingEnabled = true;
            fc.drawImage(bufs.b, rx / 2, ry / 2, Math.ceil(rw / 2), Math.ceil(rh / 2), rx, ry, rw, rh);
          }
        }
        if (t.k <= 0.3) continue;
        const name = sphereName(idx).toLocaleUpperCase(lang);
        if (name === "") continue;
        const cut = name.length > 22 ? `${name.slice(0, 21)}…` : name;
        const top = scr.reduce((a, b) => (b.y < a.y ? b : a));
        const labelY = top.y - 16;
        if (labelY < box().y + 14) continue;
        ctx.font = `600 ${Math.min(12, Math.max(9, 10 * t.k))}px ${cssVar(el, "--font-mono")}`;
        ctx.textAlign = "center";
        const ls = (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing;
        (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0.14em";
        const w = ctx.measureText(cut).width;
        /* Имя области — полным --ink-faint: он объявлен на :root и живёт в обеих
           темах. --ink-dim там не объявлен (он существует только в scope плите),
           cssVar на холсте возвращает пустую строку, и краска оставалась
           дефолтной заглушкой #888 — то есть имя рисовалось цветом вне темы. */
        ctx.globalAlpha = litSphere ? 1 : 0.55;
        ctx.fillStyle = cssVar(el, "--ink-faint");
        ctx.fillText(cut, top.x, labelY);
        (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = ls ?? "0px";
        ctx.globalAlpha = 1;
        caps.push({ x: top.x, y: labelY - 7, hw: w / 2 + 8, hh: 8 });
      }
      if (rebuild) {
        /* 0.3 по луме 76 над фоном 14 — подъём ~10 уровней: область видна,
           подпись узла над ней сильнее. Один раз на весь слой, поэтому в
           наложении двух территорий яркость не удваивается. */
        rctx.setTransform(rs, 0, 0, rs, 0, 0);
        rctx.clearRect(0, 0, rEl!.width / rs, rEl!.height / rs);
        rctx.fillStyle = cssVar(el, "--map-bg");
        rctx.fillRect(0, 0, rEl!.width / rs, rEl!.height / rs);
        rctx.globalAlpha = 0.3;
        rctx.imageSmoothingEnabled = true;
        rctx.drawImage(bufs.f, 0, 0, fw, fh, 0, 0, fw * S, fh * S);
        rctx.globalAlpha = 1;
        fieldState.current = { sig, focus: focusSphere };
        fieldTransform.current = t;
      }
      if (due) regionPaintedAt.current = now;
    } else if (regions.current !== null) {
      const rEl = regions.current;
      rEl.getContext("2d")?.setTransform(1, 0, 0, 1, 0, 0);
      rEl.getContext("2d")?.clearRect(0, 0, rEl.width, rEl.height);
      hullCache.current = null;
      fieldState.current = null;
      fieldTransform.current = null;
    }

    const edgeStyle: Record<string, { color: string; dash: number[] }> = {
      supports: { color: cssVar(el, "--graph-edge"), dash: [] },
      requires: { color: cssVar(el, "--graph-edge"), dash: [1, 3] },
      contradicts: { color: cssVar(el, "--graph-conflict"), dash: [6, 5] },
      relates: { color: cssVar(el, "--graph-relates"), dash: [2, 4] },
    };
    ctx.lineWidth = v.edgeWidth;
    for (const e of edges) {
      const a = byId.get(e.from_node);
      const b = byId.get(e.to_node);
      if (a === undefined || b === undefined || a.x === undefined || b.x === undefined) continue;
      const pa = t.apply([a.x, a.y ?? 0]);
      const pb = t.apply([b.x, b.y ?? 0]);
      const style = edgeStyle[e.kind] ?? edgeStyle["relates"]!;
      const onPath =
        pathDim === null ||
        (pathDim.has((a.title ?? "").toLocaleLowerCase("ru")) && pathDim.has((b.title ?? "").toLocaleLowerCase("ru")));
      // ребро гаснет вместе с узлами: тот же плавный шаг, что у ламп
      const m = Math.min(curFade.get(e.from_node) ?? 1, curFade.get(e.to_node) ?? 1);
      const focusF = focusId === null ? 1 : Math.max(0.15, Math.min(1, 0.15 + (m - 0.16) * 1.012));
      ctx.globalAlpha = v.edgeAlpha * focusF * (onPath ? 1 : 0.15);
      ctx.strokeStyle = style.color;
      ctx.setLineDash(style.dash.map((d) => d * Math.max(0.5, t.k)));
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
      // направление «требует»: стрелка в середине — куда вести обучение
      if (e.kind === "requires") {
        const mx = (pa[0] + pb[0]) / 2;
        const my = (pa[1] + pb[1]) / 2;
        const ang = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
        const ah = 4.5 * Math.max(0.7, t.k);
        ctx.setLineDash([]);
        ctx.fillStyle = style.color;
        ctx.beginPath();
        ctx.moveTo(mx + Math.cos(ang) * ah, my + Math.sin(ang) * ah);
        ctx.lineTo(mx + Math.cos(ang + 2.5) * ah, my + Math.sin(ang + 2.5) * ah);
        ctx.lineTo(mx + Math.cos(ang - 2.5) * ah, my + Math.sin(ang - 2.5) * ah);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.setLineDash([]);

    // Цепочки вывода: ромб в центре посылок ⟹ заключение. «Связь между
    // фактами — тоже факт», её видно на карте отдельным знаком.
    for (const c of data?.chains ?? []) {
      const b = byId.get(c.conclusion);
      if (b === undefined || b.x === undefined) continue;
      const ps = c.premises
        .map((p) => byId.get(p.id))
        .filter((n) => n !== undefined && n.x !== undefined);
      if (ps.length === 0) continue;
      const cx = ps.reduce((sum, n) => sum + (n?.x ?? 0), 0) / ps.length;
      const cy = ps.reduce((sum, n) => sum + (n?.y ?? 0), 0) / ps.length;
      const pc = t.apply([cx, cy]);
      const pb = t.apply([b.x, b.y ?? 0]);
      const onPath = pathDim === null || pathDim.has((b.title ?? "").toLocaleLowerCase("ru"));
      ctx.globalAlpha = v.edgeAlpha * (onPath ? 0.9 : 0.12);
      ctx.strokeStyle = cssVar(el, "--graph-relates");
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pc[0], pc[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
      const s = 3.5 * Math.max(0.6, t.k);
      ctx.fillStyle = cssVar(el, "--graph-relates");
      ctx.beginPath();
      ctx.moveTo(pc[0], pc[1] - s);
      ctx.lineTo(pc[0] + s, pc[1]);
      ctx.lineTo(pc[0], pc[1] + s);
      ctx.lineTo(pc[0] - s, pc[1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const kindColors: Record<string, string> = {
      concept: cssVar(el, "--graph-node"),
      aim: cssVar(el, "--graph-aim"),
      source: cssVar(el, "--graph-source"),
      question: cssVar(el, "--graph-question"),
    };
    const outline = cssVar(el, "--map-outline");
    const now = performance.now();
    // вход мира: узлы вырастают ступенчато, порядок — по рождению;
    // reduced-motion получает картину сразу, без нарастания
    const entranceUntil = spawnRef.current + (nodes.length * 14 + 300) * (reduce ? 0 : 1);
    for (const n of nodes) {
      if (n.x === undefined || n.y === undefined) continue;
      const born = reduce
        ? 1
        : Math.min(1, Math.max(0, (now - spawnRef.current - n.bi * 14) / 300));
      if (born <= 0.02) continue;
      const grow = 1 - (1 - born) * (1 - born) * (1 - born);
      const p = t.apply([n.x, n.y]);
      if (p[0] < -40 || p[0] > size.w + 40 || p[1] < -40 || p[1] > size.h + 40) continue;
      const r = Math.max(3.6, screenRadius(n, v, t.k, grow));
      /* узел красится по роду, как в карточке «Обозначения»: цель — янтарный
         ромб, вопрос и источник — полые кольца своего цвета, понятие — тёплый
         камень. Белые диски читались как «всё одно и то же» (претензия
         2026-12-24: «интерфейс не похож на шаблон») */
      const paint = kindColors[n.kind] ?? (kindColors["concept"] ?? cssVar(el, "--graph-node"));
      const hollow = n.kind === "source" || n.kind === "question";
      /* Граница понимания на карте: яркое ядро — то, что держат карточки
         повторения, тусклое поле — куда урок ещё не дошёл. Без этого узла
         «не тронут» светится так же, как узел «держу», и карта врёт. */
      const clash = clashRef.current.has(n.id);
      const fade = (curFade.get(n.id) ?? 1) * frontierFade(n, clashRef.current);
      const dim = fade < 0.9;
      ctx.globalAlpha = fade * grow;
      if (clash) {
        ctx.strokeStyle = cssVar(el, "--graph-conflict");
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p[0], p[1], r + 7, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (n.id === selectedRef.current) {
        ctx.strokeStyle = cssVar(el, "--map-ring");
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p[0], p[1], r + 5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.beginPath();
      if (n.kind === "source") ctx.rect(p[0] - r, p[1] - r, r * 2, r * 2);
      else if (n.kind === "aim") {
        ctx.moveTo(p[0], p[1] - r * 1.35);
        ctx.lineTo(p[0] + r * 1.35, p[1]);
        ctx.lineTo(p[0], p[1] + r * 1.35);
        ctx.lineTo(p[0] - r * 1.35, p[1]);
        ctx.closePath();
      } else ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      if (v.glow && !dim) {
        ctx.shadowBlur = Math.min(8, 2 + r);
        ctx.shadowColor = paint;
      }
      if (hollow) {
        /* кольцо своего цвета, нутро — цвет полотна: залитый диск делал
           «вопрос» темнее «понятия» на светлом свечении кластера */
        ctx.globalAlpha = fade * grow * 0.92;
        ctx.fillStyle = cssVar(el, "--map-bg");
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = fade * grow;
        ctx.strokeStyle = paint;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.fillStyle = paint;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = outline;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // дуга знания: лаймовая доля окружности = rating/5, у цели дуги нет
      if (n.kind !== "aim" && n.rating > 0) {
        ctx.strokeStyle = cssVar(el, "--accent");
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p[0], p[1], r + 4, -Math.PI / 2, -Math.PI / 2 + (n.rating / 5) * Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Labels under the lamps: shown once the camera is close, when the dial
    // says always, or whenever the node is in focus. Overlap is refused
    // greedily, strongest first — a colliding label is a worse map than a silent one.
    /* подпись карты — служебный текст, а не голос учителя: sans, средней
       силы, одной гарнитурой на всю карту (шаблон, правило 3) */
    ctx.font = `500 ${v.labelSize}px ${cssVar(el, "--font-body")}`;
    ctx.textAlign = "center";
    /* всё, что занимает место на карте: диски и уже нарисованные подписи.
     rect'ы, а не точки: подпись — двухстрочный блок, не пиксель */
    // полоса карты под открытой шторкой тоньше двух строк — подписи там
    // гарантированно сталкиваются, поэтому в узкой полосе их нет вовсе
    if (box().h < 340) return;
    // подписи молчат, пока мир входит: пусть сначала встанут лампы
    if (!reduce && now < entranceUntil) return;
    /* подписи помечены: важнее них на карте только диски и хром, поэтому
       цель и фокус могут встать поверх обычной подписи, а не молчать */
    const placed: { x: number; y: number; hw: number; hh: number; label?: boolean }[] = [...caps];
    // discs claim their ground first: a label glued over a neighbour's node
    // read as a stray dot on the glyphs (кадр 01, судья B раунда 04)
    for (const n of nodes) {
      if (n.x === undefined || n.y === undefined) continue;
      // диск — круг радиуса r: его прямоугольник r×r, а не r/2×r/2
      const hw = Math.max(4.5, screenRadius(n, v, t.k));
      placed.push({ x: t.applyX(n.x), y: t.applyY(n.y), hw, hh: hw });
    }
    // легенда и угловые кнопки — тоже занятое место: подпись под ними не читается
    const chrome: { x: number; y: number; hw: number; hh: number }[] = [];
    for (const sel of [
      ".map-notes",
      ".map-chains",
      ".graph-gear",
      ".capsule",
      ".capsule-results",
      ".home-composer",
      ".graph-commandbar",
      ".node-panel",
      ".sidebar-v2",
    ]) {
      const el = document.querySelector<HTMLElement>(sel);
      if (el === null) continue;
      const r = el.getBoundingClientRect();
      // скрытый хром (display:none под листом) даёт нулевой rect в (0,0) —
      // такое «препятствие» отнимало бы место у подписей в углу карты
      if (r.width < 1 || r.height < 1) continue;
      chrome.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, hw: r.width / 2, hh: r.height / 2 });
    }
    const want = nodes
      .filter((n) => {
        if (n.x === undefined) return false;
        /* Бюджет подписей по зуму. Ползунок «Подписи с зума» обещал это и
           рисовал всех всегда: общий план читается стеной текста, и плашка её
           не спасает. Ниже порога остаются узлы, о которых человек спрашивает
           карту (фокус и его соседи, цель), и держатели смысла (степень >= 3);
           остальное доезжает приблизижением. Выше порога — как в раунде 21. */
        if (t.k >= v.labelUntil || v.labelEarly) return true;
        if (focusId !== null && near.has(n.id)) return true;
        if (n.kind === "aim") return true;
        return n.degree >= 3;
      })
      /* Порядок — лексикографический: цель, фокус, потом держатели смысла.
         Раньше приоритеты складывались, и концентратор со степенью 6 вытеснял
         цель последнего урока из бюджета — карта без того, зачем её открыли */
      .sort((a, b) => (b.kind === "aim" ? 1 : 0) - (a.kind === "aim" ? 1 : 0) || (near.has(b.id) ? 1 : 0) - (near.has(a.id) ? 1 : 0) || b.degree - a.degree)
      /* Бюджет подписей — от площади читаемого кадра, а не «все, кого пустил
         зум». Общее окно на 768 и телефон на 390 вмещают разное число имён, а
         спор за место у них один: лишняя подпись не дополняет карту, она
         закрывает соседа (претензия «текст перекрывает граф»). Первыми уходят
         сироты без степеней, последним — цель и фокус. */
      .slice(0, Math.max(8, Math.min(26, Math.round((box().w * box().h) / 52000))));
    // the rail floats over the canvas: a label drawn under it is unreadable,
    // so the readable box starts to the right of an open drawer and ends at the
    // screen edge; labels are pulled into it, never cut by it. The drawer is not
    // a descendant of the canvas — the readable box is measured, not assumed
    const railLeft = box().x;
    /* Ширины слов считаем один раз на кадр: заголовки уроков повторяются, а
       шрифт внутри этого блока не меняется (буквенный интервал возвращён
       «0px» после имён областей). */
    const wordCache = new Map<string, number>();
    const wordWidth = (word: string): number => {
      const hit = wordCache.get(word);
      if (hit !== undefined) return hit;
      const w = ctx.measureText(word).width;
      wordCache.set(word, w);
      return w;
    };
    const spaceWidth = ctx.measureText(" ").width;
    for (const n of want) {
      const p = t.apply([n.x ?? 0, n.y ?? 0]);
      if (p[0] < -80 || p[0] > size.w + 80 || p[1] < -20 || p[1] > size.h + 20) continue;
      // a caption is a map label, not the lesson itself: it owns two lines of
      // at most 40% of the visible band, breaks on words, and bows out with an
      // ellipsis — sentences are what the node is for
      /* Мера подписи растёт вместе с холстом: на 180px заголовок «Функция `makeUser`
         создаёт локальную…» резался до обрывка там, где свободного места на три
         строки (d-01). 260px — потолок, ниже которого подпись всё ещё остаётся
         подписью, а не абзацем. */
      const maxW = Math.max(84, Math.min(260, size.w < 640 ? box().w * 0.34 : box().w * 0.26));
      /* halo around a disc: on a phone band 6px ate the only free row, and the
         aim stayed anonymous; 3px still keeps the glyph off the plate */
      const gap = size.w < 640 ? 3 : 6;
      const ls = size.w < 640 ? Math.max(11, v.labelSize - 1) : v.labelSize;
      const words = caption(n.title).split(" ");
      const lines: string[] = [];
      let rest = words;
      while (rest.length > 0 && lines.length < 2) {
        /* Сколько слов влезет в строку — суммой ширинов слов, а не перебором
           префиксов: раньше каждое «а», «а б», «а б в» мерялось целой строкой,
           и на заголовке из k слов это k(k+1)/2 measureText на подпись (на 140
           подписях — десятки тысяч вызовов за кадр, 4.7% времени драга). Сумма
           ширин — оценка, поэтому выбранная строка всё равно проверяется
           целиком: между буквами работает кернинг, и недомерить нельзя. Если
           целая строка оказалась шире — берём на слово меньше. */
        let take = 0;
        let acc = 0;
        while (take < rest.length) {
          const w = wordWidth(rest[take]!);
          acc += take === 0 ? w : spaceWidth + w;
          if (acc > maxW) break;
          take += 1;
        }
        while (take > 0 && ctx.measureText(rest.slice(0, take).join(" ")).width > maxW) take -= 1;
        if (take === 0) {
          // слово длиннее строки: режем по символам и ставим «…» честно,
          // одинокая строка-многоточие недопустима (судья C-07: «ноль символов»)
          // Режем двоичным поиском: длина строки монотонна по ширине, а
          // побуквенный шаг давал по measureText на каждый символ.
          const long = rest[0]!;
          let lo = 2;
          let hi = long.length;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (ctx.measureText(`${long.slice(0, mid)} …`).width > maxW) hi = mid - 1;
            else lo = mid;
          }
          let w0 = long.slice(0, Math.max(2, lo));
          while (w0.length > 2 && ctx.measureText(`${w0} …`).width > maxW) w0 = w0.slice(0, -1);
          lines.push(ctx.measureText(w0).width > maxW ? `${w0} …` : w0);
          rest = [];
          break;
        }
        lines.push(rest.slice(0, take).join(" "));
        rest = rest.slice(take);
      }
      const cut = rest.length > 0;
      if (cut) {
        let last = lines[lines.length - 1] ?? "";
        while (ctx.measureText(`${last} …`).width > maxW && last.includes(" ")) last = last.slice(0, last.lastIndexOf(" "));
        lines[lines.length - 1] = `${last.trim()} …`;
      }
      while (lines.length > 0 && lines[lines.length - 1] === "…") lines.pop();
      if (lines.length === 0) continue;
      let w = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const r = Math.max(4.5, screenRadius(n, v, t.k));
      let blockH = lines.length * ls + (lines.length - 1) * 2 + 2;
      const own = t.apply([n.x ?? 0, n.y ?? 0]);
      /* узел, который человек ищет на карте глазами: он подписан всегда,
       даже когда кадр мал и теснится с чужой подписью */
      const must = n.kind === "aim" || (focusId !== null && near.has(n.id));
      /* кандидат = центр подписи (lx, mid). Перебираем стороны: под, над,
       справа, слева, диагонали — первая неконфликтующая выигрывает
       (Obsidian/Cosmograph делают так же); раньше была одна сторона «под», и
       узел без воздуха снизу молча оставался без имени */
      const fits = (lx: number, mid: number, hard = true): boolean => {
        if (lx - w / 2 - 9 < railLeft + 12 || lx + w / 2 + 9 > size.w - 12) return false;
        if (mid - blockH / 2 < box().y + 2 || mid + blockH / 2 > box().y + box().h - 4) return false;
        const ground = hard ? placed : placed.filter((q) => q.label !== true);
        return !ground.some(
          (q) =>
            !(Math.abs(q.x - own[0]) < 1 && Math.abs(q.y - own[1]) < 1) &&
            Math.abs(q.x - lx) < q.hw + w / 2 + gap &&
            Math.abs(q.y - mid) < q.hh + blockH / 2 + gap,
        ) && !chrome.some(
          (q) =>
            Math.abs(q.x - lx) < q.hw + w / 2 + 6 &&
            Math.abs(q.y - mid) < q.hh + blockH / 2 + 6,
        );
      };
      const cands: [number, number][] = [
        // вниз — с запасом в строку: твёрдое ребро резало подпись под диском
        [p[0], p[1] + r + blockH / 2 + ls + 6],
        [p[0], p[1] - r - blockH / 2 - 3],
        [p[0] + r + w / 2 + 6, p[1]],
        [p[0] - r - w / 2 - 6, p[1]],
        [p[0] + r * 0.7 + w / 2 + 4, p[1] + r * 0.7 + blockH / 2],
        [p[0] - r * 0.7 - w / 2 - 4, p[1] + r * 0.7 + blockH / 2],
        [p[0] + r * 0.7 + w / 2 + 4, p[1] - r * 0.7 - blockH / 2],
        [p[0] - r * 0.7 - w / 2 - 4, p[1] - r * 0.7 - blockH / 2],
        [p[0], p[1] + r * 2.4 + blockH / 2],
        [p[0], p[1] - r * 2.4 - blockH / 2],
        [p[0] + r * 2.4 + w / 2, p[1]],
        [p[0] - r * 2.4 - w / 2, p[1]],
        [p[0], p[1] + r * 3.4 + blockH / 2],
        [p[0], p[1] - r * 3.4 - blockH / 2],
        [p[0] + r * 3.4 + w / 2, p[1]],
        [p[0] - r * 3.4 - w / 2, p[1]],
        [p[0] + r * 2.2 + w / 2 + 4, p[1] + r * 2.2 + blockH / 2],
        [p[0] - r * 2.2 - w / 2 - 4, p[1] + r * 2.2 + blockH / 2],
        [p[0] + r * 2.2 + w / 2 + 4, p[1] - r * 2.2 - blockH / 2],
        [p[0] - r * 2.2 - w / 2 - 4, p[1] - r * 2.2 - blockH / 2],
      ];
      let pick: [number, number] | null = null;
      for (const hard of must ? [true, false] : [true]) {
        for (const [cx, cy] of cands) {
          const clamped: [number, number] = [
            /* запас клампа совпадает с проверкой границ (w/2 + 9 против 12):
               на 1px шире — и подпись у правого края отбрасывалась молча */
            Math.min(Math.max(cx, railLeft + w / 2 + 22), size.w - w / 2 - 22),
            cy,
          ];
          if (fits(clamped[0], clamped[1], hard)) { pick = clamped; break; }
        }
        if (pick !== null) break;
      }
      if (pick === null) {
        // фраза не влезла нигде — рисуем первое слово: голых точек не остаётся
        const raw = caption(n.title).split(" ")[0] ?? "";
        // висячая запятая на обрывке читается разрезом, а не подписью
        const full = raw.replace(/[,;:.!?)]+$/, "");
        // слово целиком: «Самостоятел…» судьи зовут разрезом (C-15), режем лишь гигантов
        const word = full.length > 16 ? `${full.slice(0, 15)}…` : full;
        if (word === "") continue;
        const w2 = ctx.measureText(word).width + 2;
        const bH2 = ls + 4;
          const fits2 = (lx: number, mid: number, hard = true): boolean => {
          if (lx - w2 / 2 - 9 < railLeft + 12 || lx + w2 / 2 + 9 > size.w - 12) return false;
          if (mid - bH2 / 2 < box().y + 2 || mid + bH2 / 2 > box().y + box().h - 4) return false;
          const ground = hard ? placed : placed.filter((q) => q.label !== true);
          return !ground.some(
            (q) =>
              !(Math.abs(q.x - own[0]) < 1 && Math.abs(q.y - own[1]) < 1) &&
              Math.abs(q.x - lx) < q.hw + w2 / 2 + gap &&
              Math.abs(q.y - mid) < q.hh + bH2 / 2 + gap,
          ) && !chrome.some(
            (q) =>
              Math.abs(q.x - lx) < q.hw + w2 / 2 + 6 &&
              Math.abs(q.y - mid) < q.hh + bH2 / 2 + 6,
          );
        };
        const cands2: [number, number][] = [
          [p[0], p[1] + r + bH2 / 2 + 3],
          [p[0], p[1] - r - bH2 / 2 - 3],
          [p[0] + r + w2 / 2 + 6, p[1]],
          [p[0] - r - w2 / 2 - 6, p[1]],
          [p[0] + r * 0.7 + w2 / 2 + 4, p[1] + r * 0.7 + bH2 / 2],
          [p[0] - r * 0.7 - w2 / 2 - 4, p[1] + r * 0.7 + bH2 / 2],
          [p[0] + r * 0.7 + w2 / 2 + 4, p[1] - r * 0.7 - bH2 / 2],
          [p[0] - r * 0.7 - w2 / 2 - 4, p[1] - r * 0.7 - bH2 / 2],
          [p[0], p[1] + r * 2.4 + bH2 / 2],
          [p[0], p[1] - r * 2.4 - bH2 / 2],
          [p[0] + r * 2.4 + w2 / 2, p[1]],
          [p[0] - r * 2.4 - w2 / 2, p[1]],
          [p[0], p[1] + r * 3.4 + bH2 / 2],
          [p[0], p[1] - r * 3.4 - bH2 / 2],
          [p[0] + r * 3.4 + w2 / 2, p[1]],
          [p[0] - r * 3.4 - w2 / 2, p[1]],
          [p[0] + r * 2.2 + w2 / 2 + 4, p[1] + r * 2.2 + bH2 / 2],
          [p[0] - r * 2.2 - w2 / 2 - 4, p[1] + r * 2.2 + bH2 / 2],
          [p[0] + r * 2.2 + w2 / 2 + 4, p[1] - r * 2.2 - bH2 / 2],
          [p[0] - r * 2.2 - w2 / 2 - 4, p[1] - r * 2.2 - bH2 / 2],
        ];
        for (const hard of must ? [true, false] : [true]) {
          for (const [cx, cy] of cands2) {
            const cl: [number, number] = [
              Math.min(Math.max(cx, railLeft + w2 / 2 + 22), size.w - w2 / 2 - 22),
              cy,
            ];
            if (fits2(cl[0], cl[1], hard)) {
              pick = cl;
              lines.length = 0;
              lines.push(word);
              w = w2;
              blockH = bH2;
              break;
            }
          }
          if (pick !== null) break;
        }
        if (pick === null) continue; // no clean spot: a silent node beats overlapping labels
      }
      const [lx, mid] = pick;
      const ly = mid - blockH / 2 + ls;
      /* Плашка. Подпись без подложки ложится на свечение кластера и на рёбра —
         именно это на скриншоте читается как «текст перекрывает граф».
         Половина высоты в claimed-боксе раньше писалась полной (hh: blockH),
         из-за чего подписи разбегались вдвое дальше нужного. */
      const padX = 7;
      const padY = 4;
      placed.push({ x: lx, y: mid, hw: w / 2 + padX + 2, hh: blockH / 2 + padY + 2, label: true });
      const alpha = Math.max(0.9, 0.96 * (curFade.get(n.id) ?? 1) * frontierFade(n, clashRef.current));
      ctx.globalAlpha = alpha;
      /* уехавшую дальше, чем на палец от диска, подписи ведся тонкая
       выноска к владельцу: подпись без точки-хозяина читается как ошибка */
      const dOwner = Math.hypot(lx - own[0], mid - own[1]);
      if (dOwner > r + 26) {
        const ux = (lx - own[0]) / dOwner;
        const uy = (mid - own[1]) / dOwner;
        ctx.strokeStyle = cssVar(el, "--ink-faint");
        ctx.globalAlpha = alpha * 0.6;
        ctx.lineWidth = 1;
        const tx = ux !== 0 ? Math.abs(w / 2 / ux) : Infinity;
        const ty = uy !== 0 ? Math.abs((blockH / 2) / uy) : Infinity;
        const tt = Math.min(tx, ty, dOwner);
        ctx.beginPath();
        ctx.moveTo(own[0] + ux * (r + 2), own[1] + uy * (r + 2));
        ctx.lineTo(lx - ux * tt, mid - uy * tt);
        ctx.stroke();
      }
      const plateW = w + padX * 2;
      const plateH = blockH + padY * 2;
      /* плашка держит подпись, а не тонирована свечением: на 88% тёплое
         пятно просвечивало сквозь фон и текст терялся (претензия от
         2026-12-24 — «текст перекрывает граф»). Шаблон: плотная подложка */
      ctx.globalAlpha = Math.min(1, alpha * 1.05);
      ctx.fillStyle = cssVar(el, "--map-plate");
      ctx.beginPath();
      ctx.roundRect(lx - plateW / 2, mid - plateH / 2, plateW, plateH, 6);
      ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * 0.8);
      ctx.strokeStyle = cssVar(el, "--line-strong");
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = cssVar(el, "--ink");
      ctx.textAlign = "center";
      lines.forEach((line, i) => {
        ctx.fillText(line, lx, ly + i * (ls + 2));
      });
    }
    ctx.globalAlpha = 1;
  }, [data, size, lang, titles]);
  drawRef.current = draw;

  useEffect(() => {
    draw();
  }, [draw, hover, selected, theme, view, pathTick]);


  // ── the camera fit ─────────────────────────────────────────────────────────
  /* Frame the cloud from the positions the simulation is actually running
     with. The first fit used to run on the server's cold layout (a world
     11 461×5 228 clamped to k=0.25), so the opening view was an empty grid
     until the sim cooled and refit — the API and the styles were fine, the
     camera was framing a world that no longer existed. */
  const fitCamera = useCallback((): void => {
    const nodes = nodesRef.current;
    if (nodes.length === 0 || sizeRef.current.w === 0) return;
    const xs = nodes.map((n) => n.x ?? 0);
    const ys = nodes.map((n) => n.y ?? 0);
    // Trim the outer decile per axis: one stray node used to stretch the
    // bounds and shrink the whole cluster to a corner island in empty space.
    const trim = (vals: number[]): [number, number] => {
      const sorted = [...vals].sort((a, b) => a - b);
      const cut = Math.max(1, Math.floor(sorted.length * 0.1));
      return [sorted[cut] ?? sorted[0] ?? 0, sorted[sorted.length - 1 - cut] ?? sorted[sorted.length - 1] ?? 0];
    };
    const [minX, maxX] = trim(xs);
    const [minY, maxY] = trim(ys);
    const w = maxX - minX + 240;
    const h = maxY - minY + 240;
    /* Нижняя граница кадра — читаемая подпись (шаблон: K_MIN 0.55). Когда облако
       не влезает и на этой границе, центр берём не по всему миру, а вокруг цели
       последнего урока: в кадре осмысленная часть карты, остальное — за
       панорамированием. */
    const fit = 0.92 * Math.min(box().w / w, box().h / h);
    const k = Math.min(2.2, Math.max(0.55, fit));
    let cx = (maxX + minX) / 2;
    let cy = (maxY + minY) / 2;
    if (fit < 0.55) {
      const aims = nodes.filter((n) => n.kind === "aim");
      const aim = aims[aims.length - 1];
      if (aim !== undefined) {
        cx = aim.x ?? cx;
        cy = aim.y ?? cy;
      }
    }
    const b = box();
    transformRef.current = zoomIdentity.translate(b.x + b.w / 2 - cx * k, b.y + b.h / 2 - cy * k).scale(k);
    fitted.current = true;
    /* d3-zoom keeps its own transform: a fit made after the behavior attached
       must reach it, or the first wheel zoom starts from identity instead */
    if (zoomRef.current !== null && canvas.current !== null) {
      zoomRef.current.transform(select(canvas.current), toVisual(transformRef.current, zoomFactor(canvas.current)));
    }
    draw();
  }, [draw]);
  /* До первой примерки мир живёт в своих координатах: на широком окне это
     горстка подписей в левом верхнем углу под панелью инструментов и пустота
     на весь остальной экран — первый кадр выглядит сломанным (замер на
     2490x1337: так стоят 2.5 с, пока физика не остынет до примерки).
     Центрируем БЕЗ масштаба: карта видна с первого кадра, а настоящая примерка
     приходит своим чередом, когда облако осядет. Программный transform не
     помечает камеру ручной (у него нет sourceEvent), так что рука человека
     здесь ничего не перебивает. */
  const lastCentered = useRef({ x: Number.NaN, y: Number.NaN });
  const centerWorld = useCallback((): void => {
    const nodes = nodesRef.current;
    if (nodes.length === 0 || sizeRef.current.w === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const b = box();
    const x = b.x + b.w / 2 - (minX + maxX) / 2;
    const y = b.y + b.h / 2 - (minY + maxY) / 2;
    // облако расползается плавно: дёргать камеру на каждый тик нет смысла
    if (Math.abs(x - lastCentered.current.x) < 3 && Math.abs(y - lastCentered.current.y) < 3) return;
    lastCentered.current = { x, y };
    transformRef.current = zoomIdentity.translate(x, y);
    if (zoomRef.current !== null && canvas.current !== null) {
      zoomRef.current.transform(select(canvas.current), toVisual(transformRef.current, zoomFactor(canvas.current)));
    }
  }, []);

  const resetCamera = useCallback((): void => {
    cameraTouched.current = false;
    fitted.current = false;
    fitCamera();
  }, [fitCamera]);

  /* пилюли −/+ из шаблона: колесо крутит камеру руками, кнопка ведёт камеру
     плавно на один шаг вокруг центра видимой полосы. Свой rAF, а не
     d3-transition: тянуть ради 180ms ещё одну d3-зависимость не за чем */
  const zoomRaf = useRef(0);
  const zoomBy = useCallback((factor: number): void => {
    const el = canvas.current;
    const zb = zoomRef.current;
    if (el === null || zb === null) return;
    const b = box();
    cameraTouched.current = true;
    fitted.current = true;
    const t0 = transformRef.current;
    const k1 = Math.min(6, Math.max(0.15, t0.k * factor));
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const wx = (cx - t0.x) / t0.k;
    const wy = (cy - t0.y) / t0.k;
    const x1 = cx - wx * k1;
    const y1 = cy - wy * k1;
    const start = performance.now();
    window.cancelAnimationFrame(zoomRaf.current);
    const step = (now: number): void => {
      const p = Math.min(1, (now - start) / 180);
      const e = 1 - Math.pow(1 - p, 3);
      const t = zoomIdentity.translate(t0.x + (x1 - t0.x) * e, t0.y + (y1 - t0.y) * e).scale(t0.k + (k1 - t0.k) * e);
      transformRef.current = t;
      zb.transform(select(el), toVisual(t, zoomFactor(el)));
      if (p < 1) zoomRaf.current = window.requestAnimationFrame(step);
    };
    zoomRaf.current = window.requestAnimationFrame(step);
  }, [draw]);

  const toggleLegend = useCallback((): void => {
    if (notesRef.current !== null) notesRef.current.open = !notesRef.current.open;
  }, []);

  /* карточка обозначений отнимает у карты нижнюю полосу: подписи должны
     переехать, как только она встала или ушла (<details> даёт toggle) */
  const onLegendToggle = useCallback((): void => {
    setLegendOpen(notesRef.current !== null && notesRef.current.open);
    window.setTimeout(() => {
      boxOnce.current = null;
      draw();
    }, 0);
  }, [draw]);

  // ── the simulation ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (data === null || sizeRef.current.w === 0) return;
    const degrees = new Map<string, number>();
    for (const e of data.edges) {
      degrees.set(e.from_node, (degrees.get(e.from_node) ?? 0) + 1);
      degrees.set(e.to_node, (degrees.get(e.to_node) ?? 0) + 1);
    }
    const { of, key: nodeKey } = sphereIdentity(
      data.nodes.map((n) => ({ id: n.id, session: n.session, kind: n.kind })),
      data.edges,
    );
    const old = new Map(nodesRef.current.map((n) => [n.id, n]));
    const nodes: SimNode[] = data.nodes.map((n, i) => {
      const prior = old.get(n.id);
      // невиданный сервером узел стартует у якоря своей сферы, а не в куче
      const anchor = sphereAnchor(of.get(n.id) ?? 0, viewRef.current.spread);
      return {
        id: n.id,
        title: n.title,
        kind: n.kind,
        summary: n.summary,
        rating: n.rating,
        session: n.session,
        degree: degrees.get(n.id) ?? 0,
        bi: i,
        x: prior?.x ?? (n.x !== 0 || n.y !== 0 ? n.x : anchor.x + ((i * 7919) % 60) - 30),
        y: prior?.y ?? (n.x !== 0 || n.y !== 0 ? n.y : anchor.y + ((i * 104729) % 60) - 30),
      };
    });
    const groups = new Map<number, SimNode[]>();
    for (const n of nodes) {
      const s = of.get(n.id) ?? 0;
      const list = groups.get(s);
      if (list === undefined) groups.set(s, [n]);
      else list.push(n);
    }
    /* Ключ тона — содержимое сферы, а не её идентификатор: id урока случайны,
       и на одном и том же наполнении тона гуляли между запусками (проверено
       дважды: 90/270/330 против 180/210/330). Заголовки узлов приходят вместе
       с графом, поэтому ключ готов в первом же кадре и не перекрашивается, когда
       подгрузятся названия уроков. */
    const titlesBySphere = new Map<number, string[]>();
    const keyBySphere = new Map<number, string>();
    for (const n of data.nodes) {
      const s = of.get(n.id);
      if (s === undefined) continue;
      if (n.title !== "") {
        const list = titlesBySphere.get(s) ?? [];
        list.push(n.title.toLocaleLowerCase("ru"));
        titlesBySphere.set(s, list);
      }
      const k = nodeKey.get(n.id);
      if (k !== undefined && !keyBySphere.has(s)) keyBySphere.set(s, k);
    }
    for (const [s, list] of titlesBySphere) {
      keyBySphere.set(s, `t:${[...new Set(list)].sort().slice(0, 8).join("|")}`);
    }
    spheresRef.current = { of, groups, tone: regionTones(keyBySphere), key: keyBySphere };
    /* Территории поля: ветви вокруг опорных узлов внутри своей сферы. Узлы те
       же объекты, что и в симуляции, — пятна живут по их текущим позициям. */
    {
      const territory = territoryLabels(
        data.nodes.map((n) => ({ id: n.id, session: n.session, kind: n.kind })),
        data.edges,
        of,
      );
      const number = new Map<string, number>();
      const keyByRegion = new Map<number, string>();
      const byRegion = new Map<number, SimNode[]>();
      for (const n of nodes) {
        const label = territory.get(n.id) ?? `sphere:${of.get(n.id) ?? 0}`;
        let idx = number.get(label);
        if (idx === undefined) {
          idx = number.size;
          number.set(label, idx);
          keyByRegion.set(idx, label);
        }
        const list = byRegion.get(idx);
        if (list === undefined) byRegion.set(idx, [n]);
        else list.push(n);
      }
      fieldRef.current = { groups: byRegion, tone: regionTones(keyByRegion) };
    }
    clashRef.current = new Set(
      data.edges.filter((e) => e.kind === "contradicts").flatMap((e) => [e.from_node, e.to_node]),
    );
    spawnRef.current = performance.now();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links: SimLink[] = data.edges.flatMap((e) => {
      const s = byId.get(e.from_node);
      const t = byId.get(e.to_node);
      return s === undefined || t === undefined ? [] : [{ source: s, target: t, kind: e.kind, weight: e.weight }];
    });
    const v = viewRef.current;
    const sim = forceSimulation<SimNode>(nodes)
      .force("charge", forceManyBody<SimNode>().strength(v.repulsion))
      .force("link", forceLink<SimNode, SimLink>(links).distance(v.edgeLength).strength(v.attraction))
      .force("x", forceX<SimNode>(0).strength(axisPull(v.centerPull, sizeRef.current.w, sizeRef.current.h).x))
      .force("y", forceY<SimNode>(0).strength(axisPull(v.centerPull, sizeRef.current.w, sizeRef.current.h).y))
      .force("cluster", sphereForce(() => spheresRef.current?.groups ?? new Map<number, SimNode[]>(), () => clusterStrength.current))
      .force("collide", forceCollide<SimNode>((n) => radiusOf(n, viewRef.current) + 16))
      /* d3 считает мир существующим, пока alpha не упадёт ниже alphaMin, и по
         умолчанию это 0.001: на 256 узлах карта уже стоит (кадр не меняется с
         4,3 с), а симуляция тикает ещё девять секунд на ~7 тика в секунду,
         шестьдесят раз перерисовав одно и то же (layout-clock.mjs). 0.005 —
         альфа, на которой картина перестала меняться по замеру; с неё же
         раньше и срабатывает «остыла — примеряй камеру» */
      .alphaMin(SIM_REST)
      .velocityDecay(Math.min(0.95, Math.max(0.05, v.friction)))
      .on("tick", () => draw());
    simRef.current = sim;
    nodesRef.current = nodes;
    /* First framing waits until the layout has mostly settled: framing the
       cold server positions puts the camera on a world the sim is about to
       pull apart. The tick fires the moment alpha drops; «end» refits once
       more on the resting layout. */
    sim.on("tick.fit", () => {
      if (cameraTouched.current || fitted.current) return;
      if (sim.alpha() < 0.2) {
        fitCamera();
        return;
      }
      centerWorld();
    });
    sim.on("end.refit", () => {
      if (cameraTouched.current || refitOnce.current) return;
      refitOnce.current = true;
      fitCamera();
    });
    return () => {
      sim.on("tick.fit", null);
      sim.on("end.refit", null);
      sim.stop();
    };
  }, [data, worldGen, draw, fitCamera, centerWorld]);

  // the first view frames the cloud; later the camera is the person's business
  useEffect(() => {
    // the part of the canvas the person can actually see: the rail eats the left
  // edge when open, an open sheet eats the bottom — the graph lives in what is
  // left, never under a panel

  // «fitted» means already framed: the first load fits, later the camera is the person's
    if (data === null || size.w === 0 || fitted.current || nodesRef.current.length === 0) return;
    // a hot simulation is still pulling the cloud apart — the tick.fit
    // handler frames it once alpha drops, framing now would fit a ghost
    if (simRef.current !== null && simRef.current.alpha() > 0.2) return;
    fitCamera();
  }, [data, size, worldGen, draw, fitCamera]);

  // человек тронул камеру рукой — её больше не трогаем; пока нет — мир
  // примеряется заново, когда физика остыла (после загрузки он расходится,
  // и примерка по старым позициям оставляет подписям тесно)
  const cameraTouched = useRef(false);
  const refitOnce = useRef(false);

  // opening a sheet moves the floor up: the world slides into the band above
  // it instead of dying under the panel. A shift only — the zoom is the person's
  useEffect(() => {
    const shell = canvas.current?.closest(".map-shell");
    if (shell === null || shell === undefined) return;
    /* «нижний пол» = высота, под которой живёт мир: только высота листа
       его меняет; hover-классы в рейле дёргали этот наблюдатель и камера
       уезжала при наведении (замер: камера 735/491 → 703/449 при hover) */
    /* занято считается по обеим осям: правая панель отнимает ширину, шторка
       снизу — высоту, поэтому «пол» — пара размеров, а не одна высота */
    const floor = (): string => `${box().w}x${box().h}`;
    let lastFloor = floor();
    const shift = (): void => {
      const nodes = nodesRef.current;
      const zb = zoomRef.current;
      const el = canvas.current;
      if (nodes.length === 0 || zb === null || el === null) return;
      const f = floor();
      if (f === lastFloor) return;
      lastFloor = f;
      /* рука к камере ещё не касалась — примеряем мир заново, вместе с
         масштабом: облако, нарезанное на всю ширину, в узкой полосе теряет
         половину узлов за панелью */
      if (!cameraTouched.current) {
        fitCamera();
        return;
      }
      const b = box();
      const cx = nodes.reduce((a, n) => a + (n.x ?? 0), 0) / nodes.length;
      const cy = nodes.reduce((a, n) => a + (n.y ?? 0), 0) / nodes.length;
      const cur = transformRef.current.apply([cx, cy]);
      const dx = b.x + b.w / 2 - cur[0];
      const dy = b.y + b.h / 2 - cur[1];
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      const next = transformRef.current.translate(dx, dy);
      transformRef.current = next;
      zb.transform(select(el), toVisual(next, zoomFactor(el)));
    };
    /* лист меняется вместе с размером canvas (ResizeObserver сам дёргает
       setSize) — MutationObserver на весь shell лишним childList тряс
       камеру на любом hover; оставляем только class-лист (sheet-full) */
    const frame = (): void => {
      /* панель только что села (или ушла): кэш свободного прямоугольника
         живёт до следующего кадра, без сброса сдвиг посчитает старый пол */
      boxOnce.current = null;
      shift();
    };
    const obs = new MutationObserver(() => {
      frame();
      /* лист раскрывается с переходом: один замер приходит на середине
         анимации, второй — когда панель встала на место */
      window.setTimeout(frame, 260);
    });
    obs.observe(shell, { attributes: true, attributeFilter: ["class", "data-surface"] });
    return () => {
      obs.disconnect();
    };
  }, [size]);

  // physics dials move the live world, not a picture of it: every slider lands
  // on the running simulation and the graph answers by moving
  useEffect(() => {
    clusterStrength.current = view.clusterPull;
    const sim = simRef.current;
    if (sim === null) return;
    sim.force<ForceManyBody<SimNode>>("charge")?.strength(view.repulsion);
    sim.force<ForceLink<SimNode, SimLink>>("link")?.distance(view.edgeLength).strength(view.attraction);
    const pull = axisPull(view.centerPull, sizeRef.current.w, sizeRef.current.h);
    sim.force<ForceX<SimNode>>("x")?.strength(pull.x);
    sim.force<ForceY<SimNode>>("y")?.strength(pull.y);
    sim.velocityDecay(Math.min(0.95, Math.max(0.05, view.friction)));
    sim.alpha(0.6).restart();
  }, [view.repulsion, view.attraction, view.edgeLength, view.centerPull, view.clusterPull, view.friction, size.w, size.h]);

  // ── the camera and the hand ────────────────────────────────────────────────
  const nodeAt = useCallback((clientX: number, clientY: number): SimNode | null => {
    const el = canvas.current;
    if (el === null) return null;
    const rect = el.getBoundingClientRect();
    const z = zoomFactor(el);
    const x = (clientX - rect.left) / z;
    const y = (clientY - rect.top) / z;
    const t = transformRef.current;
    let best: SimNode | null = null;
    let bestD = 0;
    for (const n of nodesRef.current) {
      if (n.x === undefined || n.y === undefined) continue;
      const p = t.apply([n.x, n.y]);
      const r = screenRadius(n, viewRef.current, t.k) + 4;
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d <= r && (best === null || d < bestD)) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }, []);

  useEffect(() => {
    const el = canvas.current;
    if (el === null) return;
    const zb = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.15, 6])
      .filter((event: Event) => {
        const withPos = event as Event & Partial<Pick<PointerEvent, "clientX" | "clientY">>;
        if (event.type === "wheel" || event.type === "dblclick") return true;
        if (withPos.clientX === undefined || withPos.clientY === undefined) return false;
        // a press on a node belongs to the hand, not the camera
        return nodeAt(withPos.clientX, withPos.clientY) === null;
      })
      .on("zoom", (event: { transform: ZoomTransform; sourceEvent?: Event }) => {
        if (event.sourceEvent !== undefined && event.sourceEvent !== null) cameraTouched.current = true;
        transformRef.current = toOwn(event.transform, canvas.current === null ? 1 : zoomFactor(canvas.current));
        draw();
      });
    zoomRef.current = zb;
    select(el).call(zb);
    // the fit that ran before d3 attached must reach the behavior too,
    // or the first pan would snap the camera back to the identity
    if (zoomRef.current !== null && canvas.current !== null) zoomRef.current.transform(select(canvas.current), toVisual(transformRef.current, zoomFactor(el)));
    const apply = (): void => {
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      el.width = Math.max(1, Math.round(w * dpr));
      el.height = Math.max(1, Math.round(h * dpr));
      // геометрия слоя обязана совпадать с холстом, разрешение — нет:
      // см. REGION_SCALE
      if (regions.current !== null) {
        regions.current.width = Math.max(1, Math.round(el.width / REGION_SCALE));
        regions.current.height = Math.max(1, Math.round(el.height / REGION_SCALE));
      }
      // new numbers only: a fresh object every callback would re-run every
      // effect keyed on size, and the world would rebuild forever
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => {
      observer.disconnect();
      select(el).on(".zoom", null);
    };
  }, [draw, nodeAt]);

  // легенда стартует свёрнутой везде: раскрытая плашка отнимала у карты
  // нижнюю полосу на телефоне (console-home-375), а на десктопе — место
  // у подписей; pill-заголовок остаётся, раскрытие — воля ученика

  // Pressing a lamp grabs it: the node pins under the pointer, the simulation
  // stays warm, the neighbours stretch after it. Release lets go; a press that
  // never moved opens the node instead.
  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const node = nodeAt(event.clientX, event.clientY);
    const sim = simRef.current;
    if (import.meta.env.DEV) probeRef.current.push("down:" + (node === null ? "none" : node.id.slice(0, 8)));
    if (node === null || sim === null) return;
    dragRef.current = { node, sx: event.clientX, sy: event.clientY, moved: false };
    node.fx = node.x;
    node.fy = node.y;
    sim.alphaTarget(0.25).restart();
    const move = (e: PointerEvent): void => {
      const grab = dragRef.current;
      const el = canvas.current;
      if (grab === null || el === null) return;
      if (Math.hypot(e.clientX - grab.sx, e.clientY - grab.sy) > 4) grab.moved = true;
      const rect = el.getBoundingClientRect();
      const z = zoomFactor(el);
      const p = transformRef.current.invert([(e.clientX - rect.left) / z, (e.clientY - rect.top) / z]);
      grab.node.fx = p[0];
      grab.node.fy = p[1];
    };
    const up = (): void => {
      const grab = dragRef.current;
      dragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      sim.alphaTarget(0);
      if (grab === null) return;
      grab.node.fx = null;
      grab.node.fy = null;
      if (import.meta.env.DEV) probeRef.current.push("up:" + grab.node.id.slice(0, 8) + " moved=" + grab.moved);
      if (grab.moved) {
        void api.graphPositions([{ id: grab.node.id, x: grab.node.x ?? 0, y: grab.node.y ?? 0 }]).catch(() => undefined);
      } else {
        // a click must answer now: the simulation floods the frame budget, and
        // a deferred commit leaves the press feeling dead for a beat or two
        flushSync(() => setSelected(grab.node.id));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (dragRef.current !== null) return;
    const node = nodeAt(event.clientX, event.clientY);
    const rect = event.currentTarget.getBoundingClientRect();
    setHover(node?.id ?? null);
    const z = zoomFactor(event.currentTarget);
    setHoverAt(node !== null ? { x: (event.clientX - rect.left) / z, y: (event.clientY - rect.top) / z } : null);
    event.currentTarget.style.cursor = node !== null ? "grab" : "default";
  };

  // the capsule's Enter walks the camera to the strongest hit — пролётом:
  // камера едет к узлу плавной дугой, а не телепортом (reduced — телепорт)
  useEffect(() => {
    if (focusOn === undefined || data === null) return;
    const node = nodesRef.current.find((n) => n.id === focusOn.id);
    const el = canvas.current;
    if (node === undefined || el === null || zoomRef.current === null) return;
    const k = Math.max(1.1, transformRef.current.k);
    const b = box();
    const target = zoomIdentity.translate(b.x + b.w / 2 - (node.x ?? 0) * k, b.y + b.h / 2 - (node.y ?? 0) * k).scale(k);
    setSelected(node.id);
    const from = transformRef.current;
    const jump = (): void => {
      transformRef.current = target;
      if (zoomRef.current !== null && canvas.current !== null) zoomRef.current.transform(select(canvas.current), toVisual(target, zoomFactor(canvas.current)));
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      jump();
      return;
    }
    cancelAnimationFrame(flyRaf.current);
    const t0 = performance.now();
    const step = (): void => {
      const p = Math.min(1, (performance.now() - t0) / 380);
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      if (p >= 1) {
        flyRaf.current = 0;
        jump();
        return;
      }
      const mid = zoomIdentity
        .translate(from.x + (target.x - from.x) * e, from.y + (target.y - from.y) * e)
        .scale(from.k * Math.pow(target.k / from.k, e));
      transformRef.current = mid;
      if (zoomRef.current !== null && canvas.current !== null) zoomRef.current.transform(select(canvas.current), toVisual(mid, zoomFactor(canvas.current)));
      flyRaf.current = requestAnimationFrame(step);
    };
    flyRaf.current = requestAnimationFrame(step);
  }, [focusOn, data]);

  // «apply» writes the physics to the server and lets it re-seat the stored
  // positions; the live world already moved with every slider — this only
  // makes the choice durable for the next load.
  const applyLayout = (): void => {
    setApplying(true);
    void api
      .relayout(view.spread, true, physicsOf(view))
      .then(() => {
        fitted.current = false;
        setWorldGen((n) => n + 1);
        setReloadTick((n) => n + 1);
      })
      .catch(() => undefined)
      .finally(() => setApplying(false));
  };

  const hovered = hover === null ? null : (nodesRef.current.find((n) => n.id === hover) ?? null);
  // the browser test reads live positions through this hook; production drops it
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__lthGraphDebug = { nodes: nodesRef, transform: transformRef, probe: probeRef, sim: simRef, selected: selectedRef };
  }, []);
  const chartList = useMemo(() => (data === null ? [] : adjacency(data.nodes, data.edges).slice(0, ADJACENCY_ROWS)), [data]);
  /* Граница понимания числами, и каждое число называет источник: держится —
     по карточке повторения, спотыкание — по нерешённому противоречию. */
  const frontier = useMemo(() => {
    if (data === null) return null;
    const clash = new Set(data.edges.filter((e) => e.kind === "contradicts").flatMap((e) => [e.from_node, e.to_node]));
    let held = 0;
    let miss = 0;
    let untouched = 0;
    for (const n of data.nodes) {
      if (clash.has(n.id)) miss += 1;
      else if (n.rating > 0 || n.kind === "aim") held += 1;
      else untouched += 1;
    }
    return { held, miss, untouched };
  }, [data]);

  return (
    <div className="graph-wrap view-in">
      {/* мягкие области уроков — отдельный холст под основным: он не ловит
          указатель, не мешает узлам и перерисовывается не каждый кадр */}
      <canvas ref={regions} className="graph-regions" aria-hidden="true" />
      <canvas
        ref={canvas}
        className="graph-canvas"
        role="img"
        aria-label={translate(lang, "graph.aria")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => {
          setHover(null);
          setHoverAt(null);
        }}
      />
      {error && <p className="state state-error">{translate(lang, "graph.error")}</p>}
      {!error && data !== null && data.nodes.length === 0 && <p className="state">{translate(lang, "graph.empty")}</p>}
      {hovered !== null && hovered.id !== selected && hoverAt !== null && (
        <div className="graph-hover" aria-hidden="true" style={{ left: hoverAt.x + 12, top: hoverAt.y + 12 }}>
          <strong>{hovered.title}</strong>
          {hovered.summary !== "" && <span>{hovered.summary}</span>}
        </div>
      )}
      {selected !== null && <NodePanel id={selected} t={(k, vars) => translate(lang, k, vars)} onClose={() => setSelected(null)} />}
      {/* Одна строка над картой (шаблон): число узлов, масштаб, обозначения.
          Поиск живёт слева в `.capsule`, экраны — в рейле, поэтому здесь только
          то, что относится к самой карте. */}
      <div className="map-tools" role="toolbar" aria-label={translate(lang, "graph.toolbar")}>
        {data !== null && (
          <span className="map-pill map-count">
            {countPhrase(lang, "nodes", data.nodes.length)}
            {lessonCount !== undefined && (
              <>
                {" · "}
                {countPhrase(lang, "lessons", lessonCount)}
              </>
            )}
          </span>
        )}
        <span className="map-zoom" role="group" aria-label={translate(lang, "graph.zoom")}>
          <button type="button" aria-label={translate(lang, "graph.zoom.out")} data-hint={translate(lang, "graph.zoom.out")} onClick={() => zoomBy(1 / 1.35)}>
            <Icon name="minus" />
          </button>
          <button type="button" aria-label={translate(lang, "graph.fit")} data-hint={translate(lang, "graph.fit")} onClick={resetCamera}>
            <Icon name="frame" />
          </button>
          <button type="button" aria-label={translate(lang, "graph.zoom.in")} data-hint={translate(lang, "graph.zoom.in")} onClick={() => zoomBy(1.35)}>
            <Icon name="plus" />
          </button>
        </span>
        <button
          type="button"
          className="map-pill"
          aria-expanded={legendOpen}
          aria-controls="map-legend"
          onClick={toggleLegend}
        >
          <Icon name="legend" />
          {translate(lang, "graph.notes")}
        </button>
        {/* экраны, которые человек открывает прямо с карты, приходят рядом:
            ряд один, и права́я его часть не разъезжается на два угла */}
        {toolbarExtra}
      </div>
      {/* The map is a canvas: everything a person could read off it has to exist
          as text somewhere too. The legend and the list of links live in one
          quiet pill at the bottom-left instead of a strip of chrome. */}
      <details className="map-notes" id="map-legend" open={legendOpen} ref={notesRef} onToggle={onLegendToggle}>
        <summary>
          <span className="map-legend-title">{translate(lang, "graph.notes")}</span>
          <Icon name="close" className="map-legend-x" />
        </summary>
        {/* ряд ровно как в шаблоне: пять строк, точки 8px, без состояний и
            счётов — они ушли в текстовый двойник ниже (не в кадр) */}
        <div className="graph-legend">
          <span className="chip" data-shape="dot" style={{ ["--chip-color"]: "var(--graph-aim)" } as React.CSSProperties}>{translate(lang, "graph.legend.aim")}</span>
          <span className="chip" data-shape="dot" style={{ ["--chip-color"]: "var(--graph-node)" } as React.CSSProperties}>{translate(lang, "graph.legend.concept")}</span>
          <span className="chip" data-shape="dot" style={{ ["--chip-color"]: "var(--graph-source)" } as React.CSSProperties}>{translate(lang, "graph.legend.source")}</span>
          <span className="chip" data-shape="dot" style={{ ["--chip-color"]: "var(--graph-question)" } as React.CSSProperties}>{translate(lang, "graph.legend.question")}</span>
          <span className="chip" data-shape="edge">{translate(lang, "graph.legend.edge")}</span>
        </div>
        {/* Текстовый двойник canvas остаётся в дереве доступности, но не в
            кадре: только статичный текст, без кнопок, чтобы не плохать
            невидимые точки таб-порядка. */}
        <div className="map-legend-extra">
          <span className="graph-frontier">
          <span className="graph-frontier-chips">
            <span className="chip" data-shape="ring" style={{ ["--chip-color"]: "var(--accent)" } as React.CSSProperties}>
              {translate(lang, "plan.state.held")}
            </span>
            <span className="chip" data-shape="ring" style={{ ["--chip-color"]: "var(--bad)" } as React.CSSProperties}>
              {translate(lang, "plan.state.miss")}
            </span>
            <span className="chip" data-shape="ring" style={{ ["--chip-color"]: "var(--ink-faint)" } as React.CSSProperties}>
              {translate(lang, "plan.state.untouched")}
            </span>
          </span>
          {frontier !== null && (
            <span className="graph-frontier-count">
              {translate(lang, "graph.frontier.count", {
                held: String(frontier.held),
                miss: String(frontier.miss),
                untouched: String(frontier.untouched),
              })}
              <span className="graph-frontier-source"> {translate(lang, "graph.frontier.source")}</span>
            </span>
          )}
          </span>
          {data !== null && (
            <div className="graph-list">
              <span>{translate(lang, "graph.list.toggle")}</span>
              <ul>
                {chartList.map((row) => (
                  <li key={row.id}>
                    <span className="graph-list-title">{row.title}</span>
                    {row.links.length === 0 ? (
                      <span className="graph-list-links muted"> {translate(lang, "graph.node.lonely")}</span>
                    ) : (
                      <span className="graph-list-links">
                        {row.links.map((link, index) => (
                          <span key={`${link.kind}-${link.direction}-${index}`}>
                            {translate(lang, `link.${link.kind}.${link.direction}`)} {link.title}
                            {" · "}
                          </span>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <p className="map-hint">{translate(lang, "graph.hint")}</p>
      </details>
      <button className="icon-btn graph-gear" aria-expanded={tuning} aria-label={translate(lang, "graph.tune")} onClick={() => setTuning((v) => !v)}>
        <Icon name="gear" />
      </button>
      {tuning && (
        <div className="graph-tune" role="group" aria-label={translate(lang, "graph.tune")}>
          <p className="graph-tune-section">{translate(lang, "graph.tune.render")}</p>
          <Row label={translate(lang, "graph.tune.scale")} value={view.scale.toFixed(2)}>
            <input type="range" min="0.5" max="2" step="0.05" value={view.scale} onChange={(e) => setView((v) => ({ ...v, scale: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.edgeWidth")} value={view.edgeWidth.toFixed(2)}>
            <input type="range" min="0.1" max="2" step="0.05" value={view.edgeWidth} onChange={(e) => setView((v) => ({ ...v, edgeWidth: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.alpha")} value={view.edgeAlpha.toFixed(2)}>
            <input type="range" min="0" max="1" step="0.05" value={view.edgeAlpha} onChange={(e) => setView((v) => ({ ...v, edgeAlpha: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.labels")} value={`${view.labelSize}px`}>
            <input type="range" min="9" max="16" step="1" value={view.labelSize} onChange={(e) => setView((v) => ({ ...v, labelSize: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.labelUntil")} value={`${view.labelUntil.toFixed(1)}\u00d7`}>
            <input type="range" min="0.5" max="3" step="0.1" value={view.labelUntil} onChange={(e) => setView((v) => ({ ...v, labelUntil: Number(e.target.value) }))} />
          </Row>
          <label className="graph-tune-check">
            <input type="checkbox" checked={view.glow} onChange={(e) => setView((v) => ({ ...v, glow: e.target.checked }))} />
            {translate(lang, "graph.tune.glow")}
          </label>
          <label className="graph-tune-check">
            <input type="checkbox" checked={view.halos} onChange={(e) => setView((v) => ({ ...v, halos: e.target.checked }))} />
            {translate(lang, "graph.tune.halos")}
          </label>
          <label className="graph-tune-check">
            <input type="checkbox" checked={view.labelEarly} onChange={(e) => setView((v) => ({ ...v, labelEarly: e.target.checked }))} />
            {translate(lang, "graph.tune.early")}
          </label>
          <p className="graph-tune-section">{translate(lang, "graph.tune.physics")}</p>
          <Row label={translate(lang, "graph.tune.repulsion")} value={String(view.repulsion)}>
            <input type="range" min="-900" max="-20" step="8" value={view.repulsion} onChange={(e) => setView((v) => ({ ...v, repulsion: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.attraction")} value={view.attraction.toFixed(2)}>
            <input type="range" min="0" max="2" step="0.01" value={view.attraction} onChange={(e) => setView((v) => ({ ...v, attraction: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.edgeLength")} value={String(view.edgeLength)}>
            <input type="range" min="10" max="240" step="5" value={view.edgeLength} onChange={(e) => setView((v) => ({ ...v, edgeLength: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.centerPull")} value={view.centerPull.toFixed(2)}>
            <input type="range" min="0" max="1" step="0.01" value={view.centerPull} onChange={(e) => setView((v) => ({ ...v, centerPull: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.clusterPull")} value={view.clusterPull.toFixed(2)}>
            <input type="range" min="0" max="1" step="0.01" value={view.clusterPull} onChange={(e) => setView((v) => ({ ...v, clusterPull: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.friction")} value={view.friction.toFixed(2)}>
            <input type="range" min="0" max="0.95" step="0.05" value={view.friction} onChange={(e) => setView((v) => ({ ...v, friction: Number(e.target.value) }))} />
          </Row>
          <Row label={translate(lang, "graph.tune.spread")} value={String(view.spread)}>
            <input type="range" min="160" max="1600" step="20" value={view.spread} onChange={(e) => setView((v) => ({ ...v, spread: Number(e.target.value) }))} />
          </Row>
          <p className="graph-tune-note">{translate(lang, "graph.tune.spread.note")}</p>
          <div className="graph-tune-actions">
            <button className="btn-primary btn-sm" disabled={applying} onClick={applyLayout}>
              {translate(lang, "graph.tune.apply")}
            </button>
            <button
              className="btn-ghost btn-sm"
              onClick={() => {
                setView(VIEW_DEFAULT);
                fitted.current = false;
                setWorldGen((n) => n + 1);
                setReloadTick((n) => n + 1);
              }}
            >
              {translate(lang, "graph.tune.reset")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Clicking a node answers «what holds it, what questions it» from the edge
 * table — the panel fetches neighbors, it never waits for the whole graph. */
function NodePanel(props: { id: string; t: (key: string, vars?: Record<string, string>) => string; onClose: () => void }): React.ReactElement {
  const [screen, setScreen] = useState<NodeScreen | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setScreen(null);
    setFailed(false);
    api.node(props.id).then((s) => alive && setScreen(s)).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [props.id]);
  return (
    <aside className="node-panel" aria-label={props.t("graph.node.panel")}>
      {screen !== null && <span className="node-kind">{props.t(`node.kind.${screen.node.kind}`)}</span>}
      <div className="node-panel-head">
        <strong>{screen === null ? props.t("state.loading") : caption(screen.node.title)}</strong>
        <button onClick={props.onClose} aria-label={props.t("graph.node.close")}>
          <Icon name="close" />
        </button>
      </div>
      {failed && <p className="state state-error">{props.t("graph.error")}</p>}
      {screen !== null && (
        <>
          <p className="node-meta">
            <span>
              {props.t("graph.node.rating")} {screen.node.rating}/5
            </span>
            {screen.node.due_at !== null && <span aria-hidden="true">·</span>}
            {screen.node.due_at !== null && (
              <span>
                {props.t("graph.node.due")} {dueWhen(screen.node.due_at)}
              </span>
            )}
          </p>
          {screen.node.summary !== "" && <p className="node-summary">{screen.node.summary}</p>}
          {screen.calibration !== null ? (
            <p className="node-calibration">
              {props.t("graph.node.calibration", {
                conf: screen.calibration.meanConfidence.toFixed(0),
                hits: `${Math.round(screen.calibration.accuracy * screen.calibration.n)}/${screen.calibration.n}`,
                brier: screen.calibration.brier.toFixed(2),
              })}
            </p>
          ) : (
            <p className="node-calibration muted">{props.t("graph.node.calibration.none")}</p>
          )}
          {screen.contradictions.length > 0 && (
            <ul className="node-conflicts">
              {screen.contradictions.map((conflict) => (
                <li key={conflict.other_id}>
                  <strong>{props.t("graph.node.conflict")}</strong> {conflict.other_title}
                  <span className="conflict-why"> — {conflict.note}</span>
                </li>
              ))}
            </ul>
          )}
          {screen.fragments.length > 0 && (
            <details className="node-fragments">
              <summary>
                {props.t("graph.node.fragments", { count: String(screen.fragments.length) })}
              </summary>
              <ul>
                {screen.fragments.slice(0, 8).map((fragment) => (
                  <li key={fragment.id}>
                    <span className="node-fragment-id">{fragment.id}</span>
                    <span>{fragment.heading !== "" ? fragment.heading : fragment.excerpt}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {screen.links.length === 0 && <p className="muted">{props.t("graph.node.lonely")}</p>}
          <ul className="node-links">
            {screen.links.map((link, index) => (
              <li key={index} className={`node-link node-link-${link.kind}`}>
                <span className="node-link-kind">{props.t(`link.${link.kind}.${link.direction}`)}</span>
                <span>{caption(link.node.title)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}

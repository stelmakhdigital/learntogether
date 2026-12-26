/**
 * Сферы карты: связи сами рисуют области. Сфера рождается из уроков и
 * склеивается только сильными связями: два и более «опирается/требует» между
 * уроками
 * — одна тема, одна сфера. Одиночный мост сферы не склеивает: случайная отсылка
 * — не родство. Противоречия в зачёт не идут — спор не близость.
 * Одинокие узлы и цели берут сферу большинства соседей; не у кого — живут одни.
 */
export type SphereNode = { id: string; session: string; kind: string };
export type SphereEdge = { from_node: string; to_node: string; kind: string };

/** связи, которые клеем работают: опора и предварение */
const STRONG = new Set(["supports", "requires"]);

/** union-find над ключами сфер, детерминированный обход */
class Union {
  private parent = new Map<string, string>();
  find(a: string): string {
    let root = this.parent.get(a) ?? a;
    if (this.parent.get(root) === undefined) this.parent.set(root, root);
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    this.parent.set(a, root);
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

/**
 * sphereOf: node id → номер сферы (0 = крупнейшая). Тот же граф на входе — те
 * же сферы на выходе: порядок обхода фиксирован, случайности нет.
 */
function sphereLabels(nodes: readonly SphereNode[], edges: readonly SphereEdge[]): Map<string, string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const union = new Union();
  // 1. связность уроков: считаем сильные перекрёстные связи, склеиваем при ≥2
  const cross = new Map<string, number>();
  for (const e of edges) {
    if (!STRONG.has(e.kind)) continue;
    const a = byId.get(e.from_node);
    const b = byId.get(e.to_node);
    if (a === undefined || b === undefined) continue;
    if (a.kind === "aim" || b.kind === "aim") continue;
    if (a.session === "" || b.session === "" || a.session === b.session) continue;
    const key = a.session < b.session ? `${a.session}\u0000${b.session}` : `${b.session}\u0000${a.session}`;
    cross.set(key, (cross.get(key) ?? 0) + 1);
  }
  for (const [key, count] of cross) {
    if (count < 2) continue;
    const [left, right] = key.split("\u0000");
    if (left !== undefined && right !== undefined) union.union(`ses:${left}`, `ses:${right}`);
  }
  // 2. базовая метка: свой урок; без урока — своё имя (пока)
  const label = new Map<string, string>();
  for (const n of nodes) label.set(n.id, n.session === "" ? `node:${n.id}` : `ses:${union.find(`ses:${n.session}`)}`);
  // 3. бездомные и цели: большинство соседей, при равенстве — своя метка
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.from_node)?.push(e.to_node);
    adj.get(e.to_node)?.push(e.from_node);
  }
  for (const n of nodes) {
    if (n.session !== "" && n.kind !== "aim") continue;
    const count = new Map<string, number>();
    for (const other of adj.get(n.id) ?? []) {
      const own = label.get(other);
      if (own === undefined || own === `node:${n.id}`) continue;
      count.set(own, (count.get(own) ?? 0) + 1);
    }
    let best: string | null = null;
    let bestN = 1; // своё держится до строгого большинства соседей
    for (const [key, n2] of [...count.entries()].sort((x, y) => (x[1] !== y[1] ? y[1] - x[1] : x[0].localeCompare(y[0])))) {
      if (n2 > bestN) {
        best = key;
        bestN = n2;
      }
    }
    if (best !== null) label.set(n.id, best);
  }
  return label;
}

/** Идентичность сфер: номера (для массивов) и метки (для цвета).

    Метка — корень склейки (`ses:<урок>` или `node:<узел>`), а не номер: номер
    пересчитывается по размеру, и при первом же изменении состава все области
    перекрашиваются, хотя содержимое не поменялось. Тон держат за метку. */
export function sphereIdentity(nodes: readonly SphereNode[], edges: readonly SphereEdge[]) {
  const label = sphereLabels(nodes, edges);
  const size = new Map<string, number>();
  for (const l of label.values()) size.set(l, (size.get(l) ?? 0) + 1);
  const order = [...size.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l]) => l);
  const compact = new Map(order.map((l, i) => [l, i]));
  const of = new Map([...label].map(([id, l]) => [id, compact.get(l) ?? 0]));
  const key = new Map([...label].map(([id, l]) => [id, l]));
  return { of, key };
}

/** состав каждой сферы в порядке прихода узлов */
export function sphereGroups(nodes: readonly SphereNode[], sphereOf: Map<string, number>): string[][] {
  const groups: string[][] = [];
  for (const n of nodes) {
    const s = sphereOf.get(n.id) ?? 0;
    while (groups.length <= s) groups.push([]);
    groups[s]?.push(n.id);
  }
  return groups;
}

/**
 * Стартовая точка сферы на спирали: крупные ближе к центру, дальше — реже
 * (золотой угол). Только для узлов, которых сервер никогда не расставлял.
 */
export function sphereAnchor(index: number, spread: number): { x: number; y: number } {
  const golden = 2.399963229728653;
  const r = index === 0 ? 0 : spread * 0.75 * Math.sqrt(index);
  return { x: Math.cos(index * golden) * r, y: Math.sin(index * golden) * r };
}

/** выпуклая оболочка (monotone chain); <3 точек возвращает их как есть */
export function convexHull(points: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  if (points.length < 3) return [...points];
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: { x: number; y: number }[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: { x: number; y: number }[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** точки оболочки наружу от центра на pad — территория с воздухом вокруг узлов */
export function inflateHull(hull: readonly { x: number; y: number }[], pad: number): { x: number; y: number }[] {
  if (hull.length === 0) return [];
  const cx = hull.reduce((a, p) => a + p.x, 0) / hull.length;
  const cy = hull.reduce((a, p) => a + p.y, 0) / hull.length;
  return hull.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / d) * pad, y: p.y + (dy / d) * pad };
  });
}

/** Номера сфер: крупнейшая — ноль. Для массивов и индексов; цвет так брать нельзя. */
export function spheresOf(nodes: readonly SphereNode[], edges: readonly SphereEdge[]): Map<string, number> {
  return sphereIdentity(nodes, edges).of;
}

/**
 * Территории внутри сфер: ветви вокруг опорных узлов.
 *
 * Сфера — смысл урока, но урок на тридцать узлов остаётся одной сферой, и
 * поле карты заливается одним тоном (претензия 2026-12-24: «граф не похож на
 * шаблон» — у шаблона под узлами пять-шесть мягких пятен разных тонов).
 * Опорный узел держит ветвь: тот, у кого не меньше трёх связей, сильные
 * первыми, не больше шести. множественный обход в ширину раздаёт ветвям узлы,
 * не выходя за пределы своей сферы; метка ветви — её опорный узел, поэтому
 * тон держится за состав, а не за порядок номеров. Покраска поля — единственный
 * читатель этого деления: физика по-прежнему видит сферы.
 */
export function territoryLabels(
  nodes: readonly SphereNode[],
  edges: readonly SphereEdge[],
  sphereOf: Map<string, number>,
): Map<string, string> {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.from_node)?.push(e.to_node);
    adj.get(e.to_node)?.push(e.from_node);
  }
  const own = new Map(nodes.map((n) => [n.id, sphereOf.get(n.id) ?? 0]));
  const hubs = nodes
    .filter((n) => (adj.get(n.id)?.length ?? 0) >= 3)
    .sort((a, b) => (adj.get(b.id)?.length ?? 0) - (adj.get(a.id)?.length ?? 0) || a.id.localeCompare(b.id))
    .slice(0, 6);
  const label = new Map<string, string>();
  const queue: string[] = [];
  // все опоры сеются до обхода: иначе сильная ветвь съела бы слабую на старте
  for (const hub of hubs) {
    label.set(hub.id, `hub:${hub.id}`);
    queue.push(hub.id);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head]!;
    for (const next of adj.get(cur) ?? []) {
      if (label.has(next)) continue;
      if (own.get(next) !== own.get(cur)) continue;
      label.set(next, label.get(cur)!);
      queue.push(next);
    }
  }
  for (const n of nodes) {
    if (!label.has(n.id)) label.set(n.id, `sphere:${own.get(n.id) ?? 0}`);
  }
  return label;
}

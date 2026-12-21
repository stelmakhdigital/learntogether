// Сферы: уроки склеиваются только сильными связями (≥2 supports/requires);
// одинокие узлы и цели берут сферу соседей; оболочка и спираль — геометрия карты.
import test from "node:test";
import assert from "node:assert/strict";
import { convexHull, inflateHull, sphereAnchor, sphereGroups, sphereIdentity, spheresOf, type SphereEdge, type SphereNode } from "../src/lib/spheres.ts";

const node = (id: string, session = "", kind = "concept"): SphereNode => ({ id, session, kind });
const edge = (from_node: string, to_node: string, kind = "supports"): SphereEdge => ({ from_node, to_node, kind });

test("spheresOf: один мост сферы не склеивает, два — склеивают", () => {
  const nodes = [node("a", "A"), node("b", "A"), node("c", "B"), node("d", "B")];
  const oneBridge = spheresOf(nodes, [edge("a", "c")]);
  assert.notEqual(oneBridge.get("a"), oneBridge.get("c"));
  const twoBridges = spheresOf(nodes, [edge("a", "c"), edge("b", "d")]);
  assert.equal(twoBridges.get("a"), twoBridges.get("c"));
});

test("spheresOf: противоречие — не родство", () => {
  const nodes = [node("a", "A"), node("b", "B"), node("c", "A"), node("d", "B")];
  const s = spheresOf(nodes, [edge("a", "b", "contradicts"), edge("c", "d", "contradicts")]);
  assert.notEqual(s.get("a"), s.get("b"));
});

test("spheresOf: одинокий узел берёт сферу большинства соседей", () => {
  const nodes = [node("a", "A"), node("b", "A"), node("x")];
  const s = spheresOf(nodes, [edge("x", "a"), edge("x", "b")]);
  assert.equal(s.get("x"), s.get("a"));
});

test("spheresOf: цель тянется к соседям, а не к своему уроку", () => {
  const nodes = [node("a", "A"), node("aim", "A", "aim"), node("b", "B"), node("c", "B")];
  const s = spheresOf(nodes, [edge("aim", "b"), edge("aim", "c")]);
  assert.equal(s.get("aim"), s.get("b"));
  assert.notEqual(s.get("aim"), s.get("a"));
});

test("spheresOf: крупнейшая сфера получает ноль, детерминированно", () => {
  const nodes = [node("a", "A"), node("b", "A"), node("c", "A"), node("z", "Z")];
  const first = spheresOf(nodes, []);
  const again = spheresOf(nodes, []);
  assert.deepEqual([...first], [...again]);
  assert.equal(first.get("a"), 0);
  assert.notEqual(first.get("z"), 0);
  assert.equal(sphereGroups(nodes, first).length, 2);
});

test("sphereAnchor: нулевая сфера в центре, спираль расходится наружу", () => {
  const a = sphereAnchor(0, 480);
  const b = sphereAnchor(1, 480);
  const c = sphereAnchor(4, 480);
  assert.deepEqual([a.x, a.y], [0, 0]);
  assert.ok(Math.hypot(b.x, b.y) < Math.hypot(c.x, c.y));
});

test("convexHull + inflateHull: квадрат остаётся квадратом, надувается наружу", () => {
  const sq = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
    { x: 5, y: 5 },
  ];
  const hull = convexHull(sq);
  assert.equal(hull.length, 4);
  const fat = inflateHull(hull, 5);
  assert.equal(fat.length, 4);
  for (const p of fat) assert.ok(Math.hypot(p.x - 5, p.y - 5) > Math.hypot(5, 5) - 0.01);
});

// Тон области держится за идентичность сферы, а не за её номер: номер
// пересчитывается по размеру, и добавление нового урока не имеет права
// перекрашивать уже существующие области.
test("метки сфер не меняются при перенумерации", () => {
  const base = [
    { id: "a1", session: "sa", kind: "word" },
    { id: "a2", session: "sa", kind: "word" },
    { id: "b1", session: "sb", kind: "word" },
    { id: "b2", session: "sb", kind: "word" },
  ];
  const edges = [
    { from_node: "a1", to_node: "a2", kind: "requires" },
    { from_node: "b1", to_node: "b2", kind: "requires" },
  ];
  const before = sphereIdentity(base, edges);
  // новый урок больше старой сферы → он станет нулевым, старые номера сдвинутся
  const grown = [
    ...base,
    { id: "c1", session: "sc", kind: "word" },
    { id: "c2", session: "sc", kind: "word" },
    { id: "c3", session: "sc", kind: "word" },
  ];
  const after = sphereIdentity(grown, [...edges, { from_node: "c1", to_node: "c2", kind: "requires" }]);
  assert.notEqual(before.of.get("a1"), after.of.get("a1")); // номера действительно сдвинулись
  assert.equal(before.key.get("a1"), after.key.get("a1")); // а идентичность — та же
});

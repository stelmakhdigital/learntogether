// Учебный план как сущность: путь к цели выводится из requires-рёбер,
// статус шага — из FSRS-состояния узла, endpoints живут под /v1/roadmaps.
import test from "node:test";
import assert from "node:assert/strict";
import { linkNodes, upsertNode } from "@lth/data";
import { startServer } from "../src/index.ts";

type Step = { id: string; title: string; done: boolean };
type Roadmap = { id: string; title: string; goal: string; goalTitle: string; steps: Step[]; created_at: string };

function fresh() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  return { s, auth };
}

test("roadmap: путь к цели идёт от предков к потомкам, endpoints CRUD работают", async () => {
  const { s, auth } = fresh();
  const a = upsertNode(s.db, { title: "массив" });
  const b = upsertNode(s.db, { title: "срез" });
  const c = upsertNode(s.db, { title: "range по срезу" });
  linkNodes(s.db, { from: b.id, to: a.id, kind: "requires" }); // срез требует массив
  linkNodes(s.db, { from: c.id, to: b.id, kind: "requires" }); // range требует срез

  const created = await s.app.inject({
    method: "POST",
    url: "/v1/roadmaps",
    headers: auth,
    payload: { title: "к range", goal: c.id },
  });
  // созданный ресурс отвечает 201 — один контракт на весь API (m-10)
  assert.equal(created.statusCode, 201);
  const plan = created.json<Roadmap>();
  assert.deepEqual(
    plan.steps.map((st) => st.id),
    [a.id, b.id, c.id],
  );
  assert.ok(plan.steps.every((st) => st.done === false));

  // шаг считается сделанным, когда узел пережит и держится на четвёрке
  s.db.prepare("update node set rating = 4, reps = 2 where id = ?").run(a.id);
  const listed = await s.app.inject({ method: "GET", url: "/v1/roadmaps", headers: auth });
  const again = listed.json<{ roadmaps: Roadmap[] }>().roadmaps[0]!;
  assert.equal(again.steps[0]!.done, true);
  assert.equal(again.steps[1]!.done, false);

  const renamed = await s.app.inject({
    method: "PATCH",
    url: `/v1/roadmaps/${plan.id}`,
    headers: auth,
    payload: { title: "переименовано" },
  });
  assert.equal(renamed.statusCode, 200);
  const after = (await s.app.inject({ method: "GET", url: "/v1/roadmaps", headers: auth })).json<{ roadmaps: Roadmap[] }>();
  assert.equal(after.roadmaps[0]!.title, "переименовано");

  const removed = await s.app.inject({ method: "DELETE", url: `/v1/roadmaps/${plan.id}`, headers: auth });
  assert.equal(removed.json<{ ok: boolean }>().ok, true);
  const empty = (await s.app.inject({ method: "GET", url: "/v1/roadmaps", headers: auth })).json<{ roadmaps: Roadmap[] }>();
  assert.equal(empty.roadmaps.length, 0);
});

test("roadmap: пустое имя — 400, чужая цель — 404", async () => {
  const { s, auth } = fresh();
  const bad = await s.app.inject({ method: "POST", url: "/v1/roadmaps", headers: auth, payload: { title: " ", goal: "nd_x" } });
  assert.equal(bad.statusCode, 400);
  const ghost = await s.app.inject({ method: "POST", url: "/v1/roadmaps", headers: auth, payload: { title: "к луне", goal: "nd_нет" } });
  assert.equal(ghost.statusCode, 404);
});

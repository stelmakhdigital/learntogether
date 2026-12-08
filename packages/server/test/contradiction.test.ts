import test from "node:test";
import assert from "node:assert/strict";
import { createCheck, linkNodes, upsertNode } from "@lth/data";
import { shownOrder } from "@lth/domain";
import { startServer } from "../src/index.ts";

async function lesson() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "термодинамика" } })
  ).json<{ id: string }>().id;
  type Raise = { node?: string; other?: string; why?: string };
  const raise = (payload: Raise) =>
    s.app.inject({ method: "POST", url: `/v1/sessions/${id}/contradiction`, headers: auth, payload });
  return { s, auth, id, raise };
}

const nodes = (db: ReturnType<typeof startServer>["db"], sessionId: string) => {
  const a = upsertNode(db, { title: "Энтропия меры не имеет", sessionId });
  const b = upsertNode(db, { title: "Изоляция — идеализация", sessionId });
  return { a, b };
};

test("a person raises a conflict with a reason, and the feed says so", async () => {
  const { s, auth, id, raise } = await lesson();
  const { a, b } = nodes(s.db, id);

  const noWhy = await raise({ node: a.title, other: b.title, why: "  " });
  assert.equal(noWhy.statusCode, 400);
  assert.equal(noWhy.json<{ code: string }>().code, "contradiction_why", "M-19: пустая причина — отказ");

  const phantom = await raise({ node: a.title, other: "позиции нет на карте", why: "разные определения" });
  assert.equal(phantom.statusCode, 400, "противоречие заводят между названным");

  const ok = await raise({ node: a.title, other: b.title, why: "одно слово значит разное" });
  assert.equal(ok.statusCode, 200);

  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events?last=true`, headers: auth })
  ).json<{ events: { type: string; payload: { between?: string[]; why?: string } }[] }>();
  const raised = feed.events.filter((event) => event.type === "contradiction");
  assert.equal(raised.length, 1);
  assert.deepEqual(raised[0]?.payload.between, [a.title, b.title]);
  assert.equal(raised[0]?.payload.why, "одно слово значит разное", "причина в ленте, а не только в базе");

  const dock = (
    await s.app.inject({ method: "GET", url: `/v1/nodes/${b.id}`, headers: auth })
  ).json<{ contradictions: { other_title: string; note: string }[] }>();
  assert.equal(dock.contradictions[0]?.other_title, a.title, "док узла называет вторую сторону");
  assert.equal(dock.contradictions[0]?.note, "одно слово значит разное");
  await s.close();
});

test("a conflict cannot sit on top of a support (M-20)", async () => {
  const { s, id, raise } = await lesson();
  const { a, b } = nodes(s.db, id);
  linkNodes(s.db, { from: a.id, to: b.id, kind: "supports" });
  const refused = await raise({ node: b.title, other: a.title, why: "противоречим друг другу" });
  assert.equal(refused.statusCode, 409, "в обратную сторону — та же пара, тот же отказ");
  assert.equal(refused.json<{ code: string }>().code, "contradiction_refused");
  await s.close();
});

test("a defended side settles the conflict, and the transcript records it (M-22)", async () => {
  const { s, auth, id, raise } = await lesson();
  const { a, b } = nodes(s.db, id);
  await raise({ node: a.title, other: b.title, why: "одно слово значит разное" });

  // The check is about the second position; answering it correctly is the defence.
  const check = createCheck(s.db, {
    sessionId: id,
    prompt: b.title,
    reference: "Позиция верна в изолированной системе.",
    options: ["верно", "неверно"],
    correctIndex: 0,
  });
  const answered = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/answer`,
    headers: auth,
    payload: { check_id: check.id, answer: shownOrder(check.id, 2).indexOf(0) },
  });
  assert.equal(answered.statusCode, 200);

  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events?last=true`, headers: auth })
  ).json<{ events: { type: string; seq: number; payload: { between?: string[] } }[] }>();
  const settled = feed.events.filter((event) => event.type === "contradiction_resolved");
  assert.equal(settled.length, 1, "снятие названо событием");
  assert.deepEqual(settled[0]?.payload.between, [a.title, b.title], "the feed names positions in words, not ids");

  const window = (await s.app.inject({ method: "GET", url: "/v1/graph", headers: auth })).json<{
    edges: { kind: string }[];
  }>();
  assert.equal(window.edges.filter((edge) => edge.kind === "contradicts").length, 0, "снятое уходит с карты");
  await s.close();
});

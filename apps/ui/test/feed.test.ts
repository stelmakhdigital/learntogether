import test from "node:test";
import assert from "node:assert/strict";
import { mergeBySeq, openCheckId, toFeed, type FeedItem } from "../src/lib/feed.ts";
import type { EventRow } from "../src/api.ts";

function event(seq: number, type: string, actor: string, payload: Record<string, unknown>): EventRow {
  return { id: `evt_${seq}`, seq, type, actor, payload, created_at: "now" };
}

test("the feed renders speech, checks, verdicts and refusals", () => {
  const feed = toFeed([
    event(1, "say", "teacher", { text: "расскажи, что знаешь" }),
    event(2, "say", "learner", { text: "энтропия растёт" }),
    event(3, "check", "teacher", { check_id: "chk_a", prompt: "вопрос", options: ["а", "б"] }),
    event(4, "verdict", "server", { check_id: "chk_a", verdict: "correct" }),
    event(5, "tool_failed", "server", { why: "нужны два варианта" }),
  ]);
  assert.deepEqual(feed.map((item) => item.kind), ["say", "say", "check", "verdict", "refused"]);
  assert.equal(openCheckId(feed), null, "отвеченная проверка не жмёт кнопку");
});

test("a row of identical refusals collapses into one line", () => {
  const spam = [1, 2, 3, 4, 5].map((n) => event(n, "tool_failed", "server", { why: "нужны два варианта" }));
  const feed = toFeed([...spam, event(6, "tool_failed", "server", { why: "ключ вне списка" })]);
  assert.deepEqual(
    feed.flatMap((item) => (item.kind === "refused" ? [item.why] : [])),
    ["нужны два варианта", "ключ вне списка"],
  );
});

test("only the newest unanswered check is open", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_a", prompt: "p", options: ["а"] }),
    event(2, "verdict", "server", { check_id: "chk_a", verdict: "no_answer" }),
    event(3, "check", "teacher", { check_id: "chk_b", prompt: "p", options: ["а"] }),
  ]);
  assert.equal(openCheckId(feed), "chk_b");
});

test("aim becomes a contract card, phase lives in the header not the feed", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([
    event(1, "aim", "teacher", { aim: "разобрать энтропию", ready_when: "объясню сам" }),
    event(2, "phase", "server", { phase: "probing" }),
  ]);
  assert.equal(feed.length, 1);
  const first = feed[0]!;
  assert.ok(first.kind === "aim" && first.aim === "разобрать энтропию" && first.ready === "объясню сам");
});

test("a born node is a named fact, never a raw event name", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([event(1, "node", "server", { node_id: "nd_1", title: "Энтропия", from: "verdict" })]);
  assert.equal(feed.length, 1);
  assert.ok(feed[0]?.kind === "node" && feed[0]?.title === "Энтропия");
});

test("reasoning blocks arrive collapsed together, the slider maps to 1..5", async () => {
  const { toFeed, confidenceLevel } = await import("../src/lib/feed.ts");
  const feed = toFeed([
    event(1, "thinking", "teacher", { text: "первая мысль" }),
    event(2, "thinking", "teacher", { text: "вторая мысль" }),
    event(3, "say", "teacher", { text: "итог" }),
  ]);
  assert.equal(feed.length, 2, "два размышления одного хода — один блок");
  const first = feed[0]!;
  assert.ok(first.kind === "thinking" && first.text.includes("первая мысль") && first.text.includes("вторая мысль"));
  assert.deepEqual(
    [0, 5, 33, 100, 250].map(confidenceLevel),
    [0, 1, 2, 5, 5],
    "проценты шкалы уверенности",
  );
});

test("attached material is a named note with a preview, not the whole file", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([event(1, "material", "learner", { name: "конспект.md", text: "а".repeat(500) })]);
  assert.equal(feed.length, 1);
  const item = feed[0]!;
  assert.ok(
    item.kind === "material" && item.name === "конспект.md" && item.chars === 500 && item.preview.length === 200,
  );
});

test("a background job names itself in the feed", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([event(1, "job", "server", { job_id: "jb_1", kind: "background", instruction: "извлеки узлы" })]);
  assert.equal(feed.length, 1);
  const item = feed[0]!;
  assert.ok(item.kind === "job" && item.instruction === "извлеки узлы");
});

test("two readings of one transcript join by seq, from either end", () => {
  const held = [event(3, "say", "teacher", { text: "третий" }), event(4, "say", "teacher", { text: "четвёртый" })];
  const tail = [event(4, "say", "teacher", { text: "четвёртый" }), event(5, "say", "teacher", { text: "пятый" })];
  assert.deepEqual(mergeBySeq(held, tail).map((row) => row.seq), [3, 4, 5], "довеска хвоста не удваивает событие");
  const older = [event(1, "say", "teacher", { text: "первый" }), event(2, "say", "teacher", { text: "второй" })];
  assert.deepEqual(mergeBySeq(older, held).map((row) => row.seq), [1, 2, 3, 4], "страница истории встаёт перед тем, что уже читают");
  assert.deepEqual(mergeBySeq([event(9, "say", "teacher", {})], [event(2, "say", "teacher", {})]).map((r) => r.seq), [2, 9], "порядок задаётся seq, а не тем, кто где лежал");
});

test("a conflict and its end arrive as full lines, not as ids", () => {
  const feed = toFeed([
    event(1, "contradiction", "learner", { between: ["A", "B"], why: "одно слово — два смысла" }),
    event(2, "contradiction_resolved", "server", { between: ["A", "B"], why: "одно слово — два смысла" }),
  ]);
  const [raised, settled] = feed as Extract<typeof feed[number], { kind: "contradiction" }>[];
  assert.equal(raised?.resolved, false);
  assert.equal(settled?.resolved, true, "снятие остаётся в ленте рядом с тем, где спор был");
  assert.deepEqual(raised?.between, ["A", "B"]);
  assert.equal(raised?.why, "одно слово — два смысла", "причина — часть строки, а не справка по наведению");

  const broken = toFeed([event(3, "contradiction", "learner", { between: "не массив", why: 42 })]);
  assert.deepEqual((broken[0] as { between: string[] }).between, ["", ""], "нестыковка не роняет ленту");
});

test("a born card is a named fact, an unknown type stays quiet and readable", () => {
  const feed = toFeed([
    event(1, "card", "server", { card_id: "cd_1", cue: "что энтропия считает?", points: ["число"] }),
    event(2, "something_new", "server", { x: 1 }),
  ]);
  assert.deepEqual(feed.map((item) => item.kind), ["cards_added", "unknown"]);
  const [card, unknown] = feed as [Extract<FeedItem, { kind: "cards_added" }>, Extract<FeedItem, { kind: "unknown" }>];
  assert.equal(card.created, 1);
  assert.equal(unknown.type, "something_new");
});

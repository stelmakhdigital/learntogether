import test from "node:test";
import assert from "node:assert/strict";
import { checkState, mergeBySeq, openCheckId, planNodeStates, probeBoundary, probeRows, toFeed, type FeedItem } from "../src/lib/feed.ts";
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

test("phase events become seams, repeats collapse", () => {
  const feed = toFeed([
    event(1, "phase", "server", { phase: "probing" }),
    event(2, "phase", "server", { phase: "probing" }),
    event(3, "say", "teacher", { text: "погнали" }),
    event(4, "phase", "server", { phase: "teaching" }),
  ]);
  assert.deepEqual(
    feed.filter((item) => item.kind === "phase").map((item) => (item.kind === "phase" ? item.phase : "")),
    ["probing", "teaching"],
  );
});

test("a row of identical refusals collapses into one line", () => {
  const spam = [1, 2, 3, 4, 5].map((n) => event(n, "tool_failed", "server", { why: "нужны два варианта" }));
  const feed = toFeed([...spam, event(6, "tool_failed", "server", { why: "ключ вне списка" })]);
  assert.deepEqual(
    feed.flatMap((item) => (item.kind === "refused" ? [item.why] : [])),
    ["нужны два варианта", "ключ вне списка"],
  );
});

test("the verdict carries the pick and the key in shown order; old ones carry nothing", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_a", prompt: "p", options: ["б", "а"] }),
    event(2, "verdict", "server", { check_id: "chk_a", verdict: "incorrect", answer: 0, correct: 1 }),
    event(3, "check", "teacher", { check_id: "chk_b", prompt: "p", options: ["а"] }),
    event(4, "verdict", "server", { check_id: "chk_b", verdict: "correct" }),
  ]);
  const graded = feed[1];
  assert.equal(graded?.kind, "verdict");
  if (graded?.kind === "verdict") {
    assert.equal(graded.answer, 0, "выбор ученика в порядке показа");
    assert.equal(graded.correct, 1, "ключ в порядке показа");
  }
  const old = feed[3];
  assert.equal(old?.kind === "verdict" && old.answer, null, "старые транскрипты без выбора не ломают карточку");
  assert.equal(old?.kind === "verdict" && old.correct, null);
});

test("only the newest unanswered check is open", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_a", prompt: "p", options: ["а"] }),
    event(2, "verdict", "server", { check_id: "chk_a", verdict: "no_answer" }),
    event(3, "check", "teacher", { check_id: "chk_b", prompt: "p", options: ["а"] }),
  ]);
  assert.equal(openCheckId(feed), "chk_b");
});

test("aim becomes a contract card, phase becomes a seam in the feed", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([
    event(1, "aim", "teacher", { aim: "разобрать энтропию", ready_when: "объясню сам" }),
    event(2, "phase", "server", { phase: "probing" }),
  ]);
  assert.equal(feed.length, 2);
  const first = feed[0]!;
  assert.ok(first.kind === "aim" && first.aim === "разобрать энтропию" && first.ready === "объясню сам");
  assert.deepEqual(feed[1], { kind: "phase", phase: "probing", seq: 2 });
});

test("a born node is a named fact, never a raw event name", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([event(1, "node", "server", { node_id: "nd_1", title: "Энтропия", from: "verdict" })]);
  assert.equal(feed.length, 1);
  assert.ok(feed[0]?.kind === "node" && feed[0]?.title === "Энтропия");
});

test("reasoning blocks arrive collapsed together", async () => {
  const { toFeed } = await import("../src/lib/feed.ts");
  const feed = toFeed([
    event(1, "thinking", "teacher", { text: "первая мысль" }),
    event(2, "thinking", "teacher", { text: "вторая мысль" }),
    event(3, "say", "teacher", { text: "итог" }),
  ]);
  assert.equal(feed.length, 2, "два размышления одного хода — один блок");
  const first = feed[0]!;
  assert.ok(first.kind === "thinking" && first.text.includes("первая мысль") && first.text.includes("вторая мысль"));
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

test("a card knows whether it is an answer form, an outcome, or history", () => {
  // After a restart the picture must be the same: the answered card is not a
  // form again, and a question nobody answered does not dress up as one either.
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_old", prompt: "p", options: ["а"] }),
    event(2, "check", "teacher", { check_id: "chk_open", prompt: "p", options: ["а"] }),
    event(3, "check", "teacher", { check_id: "chk_done", prompt: "p", options: ["а", "б"] }),
    event(4, "verdict", "server", { check_id: "chk_done", verdict: "incorrect", answer: 1, correct: 0 }),
  ]);
  assert.equal(checkState(feed, "chk_done"), "graded", "оценённая карточка — итог");
  assert.equal(checkState(feed, "chk_open"), "open", "отвечается последний без ответа");
  assert.equal(checkState(feed, "chk_old"), "history", "старый вопрос — история, а не форма");
});

test("the verdict carries the learner's own reasoning to the card", () => {
  const feed = toFeed([
    event(1, "say", "learner", { text: "выбрал по размеру" }),
    event(2, "verdict", "server", { check_id: "chk_a", verdict: "correct", reasoning_of: 1 }),
    event(3, "verdict", "server", { check_id: "chk_b", verdict: "correct" }),
  ]);
  const withWhy = feed[1];
  assert.equal(withWhy?.kind, "verdict");
  if (withWhy?.kind === "verdict") {
    assert.equal(withWhy.reasoning, "выбрал по размеру", "свои слова подъезжают по seq");
    assert.equal(withWhy.reasoningSeq, 1, "и называют линию, откуда они");
  }
  const bare = feed[2];
  assert.equal(bare?.kind === "verdict" && bare.reasoning, "", "без причины — пустая строка");
  assert.equal(bare?.kind === "verdict" && bare.reasoningSeq, null);
});

test("a failed turn is its own visible line, not raw JSON noise", () => {
  const feed = toFeed([
    event(1, "say", "learner", { text: "давай разберём" }),
    event(2, "turn_failed", "server", { why: "connect ECONNREFUSED" }),
  ]);
  const failed = feed.find((item) => item.kind === "refused");
  assert.ok(failed && failed.kind === "refused" && failed.reason === "turn_failed");
  assert.equal(failed.why, "connect ECONNREFUSED");
});

test("an executed tool leaves a trace line with the server's result words", () => {
  const feed = toFeed([
    event(1, "tool", "server", { tool: "aim_set", note: "цель принята" }),
    event(2, "tool", "server", { tool: "phase_set", note: "фаза probing" }),
  ]);
  assert.deepEqual(
    feed.map((item) => item.kind),
    ["trace", "trace"],
  );
  const first = feed[0] as Extract<FeedItem, { kind: "trace" }>;
  assert.equal(first.tool, "aim_set");
  assert.equal(first.note, "цель принята");
});

test("смысл проверки доходит до ленты, старые записи читаются как understand", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_p", prompt: "что держишь", options: ["а", "б"], purpose: "probe" }),
    event(2, "check", "teacher", { check_id: "chk_x", prompt: "старая без поля", options: ["а", "б"] }),
    event(3, "check", "teacher", { check_id: "chk_bad", prompt: "мусор", options: ["а", "б"], purpose: "qwerty" }),
  ]);
  const purposes = feed.flatMap((item) => (item.kind === "check" ? [item.purpose] : []));
  assert.deepEqual(purposes, ["probe", "understand", "understand"], "неизвестное значение не проходит");
});

test("граница понимания строится по оценённым пробам и не смотрит на слова", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_1", prompt: "проб 1", options: ["а", "б"], purpose: "probe" }),
    event(2, "verdict", "server", { check_id: "chk_1", verdict: "correct" }),
    event(3, "check", "teacher", { check_id: "chk_2", prompt: "проб 2", options: ["а", "б"], purpose: "probe" }),
    // проб 2 ещё ждёт ответа — в строке его нет
    event(4, "check", "teacher", { check_id: "chk_3", prompt: "проб 3", options: ["а", "б"], purpose: "probe" }),
    event(5, "verdict", "server", { check_id: "chk_3", verdict: "incorrect" }),
    event(6, "check", "teacher", { check_id: "chk_4", prompt: "не проб", options: ["а", "б"] }),
    event(7, "verdict", "server", { check_id: "chk_4", verdict: "incorrect" }),
  ]);
  const rows = probeRows(feed);
  assert.deepEqual(rows.map((row) => [row.checkId, row.held]), [["chk_1", true], ["chk_3", false]]);
  assert.equal(probeBoundary(rows), 1, "граница — на первом проломе");
});

test("проба без пролома нет границы, пробы без вердикта — нет строки", () => {
  const all = toFeed([
    event(1, "check", "teacher", { check_id: "chk_1", prompt: "проб", options: ["а", "б"], purpose: "probe" }),
    event(2, "verdict", "server", { check_id: "chk_1", verdict: "correct" }),
  ]);
  assert.equal(probeBoundary(probeRows(all)), -1, "держит всё, о чём спрашивали");
  const none = toFeed([
    event(1, "check", "teacher", { check_id: "chk_1", prompt: "проб", options: ["а", "б"], purpose: "probe" }),
  ]);
  assert.deepEqual(probeRows(none), [], "по неотвеченному пробy границу не рисуют");
});

test("состояние шага пути решает последний вердикт, а не слова", () => {
  const feed = toFeed([
    event(1, "check", "teacher", { check_id: "chk_a", prompt: "шаг a", options: ["а", "б"], plan_node: "shag-a" }),
    event(2, "verdict", "server", { check_id: "chk_a", verdict: "incorrect" }),
    // тот же шаг переспросили и ученик держит: последний вердикт решает
    event(3, "check", "teacher", { check_id: "chk_b", prompt: "шаг a ещё раз", options: ["а", "б"], plan_node: "shag-a" }),
    event(4, "verdict", "server", { check_id: "chk_b", verdict: "correct" }),
    event(5, "check", "teacher", { check_id: "chk_c", prompt: "шаг c", options: ["а", "б"], plan_node: "shag-c" }),
    event(6, "verdict", "server", { check_id: "chk_c", verdict: "unknown_admitted" }),
    // не slug — не шаг пути
    event(7, "check", "teacher", { check_id: "chk_d", prompt: "не шаг", options: ["а", "б"], plan_node: "вне плана" }),
    event(8, "verdict", "server", { check_id: "chk_d", verdict: "correct" }),
    // шаг без вердикта состояния не имеет
    event(9, "check", "teacher", { check_id: "chk_e", prompt: "шаг e", options: ["а", "б"], plan_node: "shag-e" }),
  ]);
  assert.deepEqual([...planNodeStates(feed).entries()], [["shag-a", "held"], ["shag-c", "miss"]]);
});

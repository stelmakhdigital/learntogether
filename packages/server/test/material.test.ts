import test from "node:test";
import assert from "node:assert/strict";
import { scriptedTransport } from "@lth/models";
import { upsertNode } from "@lth/data";
import { startServer } from "../src/index.ts";
import { seedGradedProbes } from "./seedProbes.ts";

const TEXT = "# Введение\n\n" + "Энтропия меры не имеет. ".repeat(120) + "\n\n# Законы\n\n" + "Изоляция — идеализация. ".repeat(120);

async function lessonWithMaterial(transport?: ReturnType<typeof scriptedTransport>) {
  const s = startServer({ dbFile: ":memory:", token: "t", ...(transport === undefined ? {} : { transport }) });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "термодинамика" } })
  ).json<{ id: string }>().id;
  const sent = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/material`,
    headers: auth,
    payload: { name: "doc.md", text: TEXT },
  });
  return { s, auth, id, sent };
}

test("material is indexed at the door, and coverage names what is still unread", async () => {
  const { s, auth, id, sent } = await lessonWithMaterial();
  assert.equal(sent.statusCode, 200);
  const body = sent.json<{ seq: number; fragments: number; capped: boolean }>();
  assert.ok(body.fragments > 1, "файл разбит, а не объявлен одним куском");
  assert.equal(body.capped, false);

  const coverage = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/coverage`, headers: auth })
  ).json<{ materials: { name: string; fragments: number; covered: number; uncovered: { excerpt: string }[] }[] }>();
  const material = coverage.materials[0]!;
  assert.equal(material.name, "doc.md");
  assert.equal(material.fragments, body.fragments, "число на экране и число при загрузке — одно число");
  assert.equal(material.covered, 0);
  assert.equal(material.uncovered.length, material.fragments, "непокрытое называется списком, а не только долей (M-18)");
  assert.ok(material.uncovered.every((row) => row.excerpt.length > 0));
  await s.close();
});

test("coverage moves only when a node vouches for a fragment, in the phase that may write", async () => {
  // Урок проходится по-настоящему: в start инструмента нет, в planned ещё нет
  // узла, и только teaching закрывает фрагменты.
  const transport = scriptedTransport([
    {
      text: "",
      toolCalls: [
        { id: "m1", name: "mark_covered", args: { node_title: "Энтропия", fragment_ids: ["1:1"] } },
        { id: "p1", name: "phase_set", args: { phase: "probing" } },
      ],
      stop: "unknown",
    },
    // проверка — уже следующий ход: переход фазы передал ход ученику,
    // новых вопросов учитель в том же ходу не заводит
    {
      text: "",
      toolCalls: [
        {
          id: "c1",
          name: "check_ask",
          args: {
            prompt: "Что растёт при неопределённости?",
            options: ["энтропия", "порядок"],
            correct_index: 0,
            reference: "энтропия",
            purpose: "probe",
          },
        },
      ],
      stop: "unknown",
    },
    {
      text: "",
      toolCalls: [
        { id: "p2", name: "phase_set", args: { phase: "planned" } },
      ],
      stop: "unknown",
    },
    {
      text: "",
      toolCalls: [
        { id: "p3", name: "phase_set", args: { phase: "teaching" } },
        { id: "m2", name: "mark_covered", args: { node_title: "Энтропия", fragment_ids: ["1:1", "9:9"] } },
      ],
      stop: "unknown",
    },
  ]);
  const { s, auth, id } = await lessonWithMaterial(transport);
  upsertNode(s.db, { title: "Энтропия", kind: "concept", sessionId: id });
  // два пробных вопроса заводятся напрямую: тест про покрытие, не про ритуал
  seedGradedProbes(s.db, id, 2);

  const first = await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth, payload: {} });
  assert.equal(first.statusCode, 200);
  // проверка заводится вторым ходом — первым был переход в probing
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth, payload: {} });
  const checkId = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth })
  ).json<{ events: { type: string; payload: { check_id?: string } }[] }>().events.find(
    (e) => e.type === "check",
  )?.payload.check_id;
  assert.ok(checkId !== undefined, "проверка заведена — без неё teaching не открывается");
  assert.equal(
    (
      await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/answer`, headers: auth, payload: { check_id: checkId, answer: 0 } })
    ).statusCode,
    200,
  );
  assert.equal(
    (await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth, payload: {} })).statusCode,
    200,
  );
  // ещё ход: planned передал ход, teaching + отметка покрытия — следующим
  assert.equal(
    (await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth, payload: {} })).statusCode,
    200,
  );

  const coverage = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/coverage`, headers: auth })
  ).json<{ materials: { covered: number }[] }>();
  assert.equal(coverage.materials[0]?.covered, 1, "одно покрытие — одна отметка, включая отказ в ранней фазе");

  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth })
  ).json<{ events: { type: string; payload: { tool?: string } }[] }>().events;
  assert.ok(
    feed.some((e) => e.type === "tool_denied" && e.payload.tool === "mark_covered"),
    "в фазе start инструмента нет, и попытка записана отказом, а не тишиной",
  );
  assert.ok(feed.some((e) => e.type === "coverage"), "серверная отметка — событие ленты, а не молчаливый апдейт");
  await s.close();
});

test("a model that cannot see ids is told where to take them", async () => {
  const transport = scriptedTransport(["подсказка получена"]);
  const { s, auth, id } = await lessonWithMaterial(transport);
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth, payload: {} });
  const asked = transport.asked[0]!.messages[0]!.content;
  assert.match(String(asked), /Покрытие материала «doc\.md»: 0 из \d+/, "модель знает, сколько осталось");
  assert.match(String(asked), /Непокрытые id: 1:1/, "и видит настоящие id, а не выдумывает (M-16)");
  await s.close();
});

test("a file bigger than the budget stops early and says so", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "том" } })
  ).json<{ id: string }>().id;
  // just under MATERIAL_LIMIT (200k): the split must stop at its own budget
  // куски по ~1200 знаков: каждый своим фрагментом, и их больше бюджета (120)
  const tooBig = Array.from({ length: 150 }, (_, i) => `Кусок ${i}. ${"слова ".repeat(165)}`).join("\n\n");
  const sent = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/material`,
    headers: auth,
    payload: { name: "том.txt", text: tooBig },
  });
  const body = sent.json<{ fragments: number; capped: boolean }>();
  assert.equal(sent.statusCode, 200, "файл под лимитом материала принят");
  assert.equal(body.capped, true, "обрезка бюджета названа, а не спрятана в «покрыто 100%»");
  assert.ok(body.fragments > 1);
  await s.close();
});

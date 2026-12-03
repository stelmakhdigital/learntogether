import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

test("a background job runs a real turn and writes it into the lesson", async () => {
  const transport = scriptedTransport([call_("say", { text: "извлёк три узла из материала" }), "отовсюду"]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const enq = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/background`,
    headers: auth,
    payload: { instruction: "извлеки узлы из последнего материала" },
  });
  assert.equal(enq.statusCode, 202);
  let status = "";
  for (let i = 0; i < 50 && status !== "done"; i += 1) {
    const jobs = (await s.app.inject({ method: "GET", url: "/v1/jobs", headers: auth })).json<{
      jobs: { status: string; detail: string }[];
    }>().jobs;
    status = jobs[0]?.status ?? "";
    if (status === "done" || status === "failed") break;
    await sleep(20);
  }
  assert.equal(status, "done");
  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth })
  ).json<{ events: { type: string; payload: { text?: string } }[] }>();
  assert.ok(feed.events.some((e) => e.type === "job"), "работа названа в ленте");
  assert.ok(
    feed.events.some((e) => e.type === "say" && e.payload.text === "извлёк три узла из материала"),
    "фоновый ход пишет в урок то же, что обычный",
  );
  const second = transport.asked[1]!;
  assert.ok(
    second.messages.some((m) => typeof m.content === "string" && m.content.startsWith("[сервер] фоновая работа:")),
    "указание дошло до модели",
  );
  await s.close();
});

test("a job without a model names the reason, an empty instruction never enters the queue", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const bad = await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/background`, headers: auth, payload: {} });
  assert.equal(bad.statusCode, 400);
  await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/background`,
    headers: auth,
    payload: { instruction: "сделай" },
  });
  for (let i = 0; i < 50; i += 1) {
    const jobs = (await s.app.inject({ method: "GET", url: "/v1/jobs", headers: auth })).json<{
      jobs: { status: string; detail: string }[];
    }>().jobs;
    if (jobs[0]?.status === "failed") {
      assert.equal(jobs[0]?.detail, "модель не настроена");
      await s.close();
      return;
    }
    await sleep(20);
  }
  await s.close();
  assert.fail("работа без модели обязана назвать причину отказа");
});

test("research runs on background rights and is refused the method", async () => {
  const transport = scriptedTransport([
    call_("phase_set", { phase: "teaching" }),
    call_("say", { text: "вот что нашлось рядом с темой" }),
    "готово",
  ]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "энтропия" } })
  ).json<{ id: string }>().id;
  const enq = await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/research`, headers: auth, payload: {} });
  assert.equal(enq.statusCode, 202, "research заводится без указания — человек просит «копай», а не пишет промпт");
  let done = false;
  for (let i = 0; i < 60 && !done; i += 1) {
    const jobs = (await s.app.inject({ method: "GET", url: "/v1/jobs", headers: auth })).json<{
      jobs: { kind: string; status: string }[];
    }>().jobs;
    const job = jobs.find((j) => j.kind === "research");
    assert.ok(job !== undefined, "работа названа по виду");
    done = job?.status === "done" || job?.status === "failed";
    if (!done) await sleep(20);
  }
  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth })
  ).json<{ events: { type: string; payload: { text?: string; tool?: string; mode?: string } }[] }>().events;
  assert.ok(
    feed.some((e) => e.type === "tool_denied" && e.payload.tool === "phase_set" && e.payload.mode === "background"),
    "фаза фоновой работе не подчиняется, и отказ называет правило, а не фазу",
  );
  assert.ok(
    feed.some((e) => e.type === "say" && e.payload.text === "вот что нашлось рядом с темой"),
    "находка приходит в ту же ленту, что и слово учителя",
  );
  assert.ok(
    transport.asked.some((r) =>
      r.messages.some((m) => typeof m.content === "string" && m.content.includes("research")),
    ),
    "модели сказано, какая на неё работа, а не briefing фазы урока",
  );
  await s.close();
});

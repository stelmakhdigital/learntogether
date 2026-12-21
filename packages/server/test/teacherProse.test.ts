import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";

function server(replies: (string | ScriptedReply)[]) {
  const s = startServer({ dbFile: ":memory:", token: "t", transport: scriptedTransport(replies) });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method: method, url: url, headers: { authorization: `Bearer ${s.token}` } };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  const newSession = async (): Promise<string> =>
    (await call("POST", "/v1/sessions", { body: { title: "урок" } })).json<{ id: string }>().id;
  return { ...s, call, newSession };
}

/* Поток «учитель ответил прозой, ничего не вызвав» жил под потолком reference
   (1500), тогда как инструмент say имеет свой потолок (4000). Объяснение с
   diagrams резалось посередине: на экране оставался незакрытый ```mermaid, и
   лента показывала его текстом с палками вместо схемы. */
test("a prose-only teacher turn is stored whole, not at the reference ceiling", async () => {
  const long = `${"Объяснение. ".repeat(200)}\`\`\`mermaid\nflowchart TD\n  A["x"] --> B["y"]\n`;
  assert.ok(long.length > 1500, `заготовка должна быть длиннее 1500, сейчас ${long.length}`);
  const s = server([{ text: long, toolCalls: [], stop: "stop" }]);
  const id = await s.newSession();
  const turn = await s.call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);

  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: { text?: string } }[];
  }>();
  const said = feed.events.filter((e) => e.type === "say" && typeof e.payload.text === "string");
  assert.equal(said.length, 1, "учительская проза дошла до ленты");
  const first = said[0];
  assert.ok(first !== undefined, "событие say на месте");
  assert.equal(first.payload.text, long, "ни одного знака среза: текст хранится целиком");

  await s.app.close();
});

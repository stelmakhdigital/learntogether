import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport } from "@lth/models";
import { startServer } from "../src/index.ts";

test("the provider setting saves without its key on the wire and drives the turn", async () => {
  const seen: string[] = [];
  const s = startServer({
    dbFile: ":memory:",
    token: "t",
    makeTransport: (config) => {
      seen.push(`${config.base}|${config.model}|${config.apiKey}`);
      return scriptedTransport([{ text: "сказано", toolCalls: [], stop: "unknown" }]);
    },
  });
  const call = async (
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method, url, headers: { authorization: "Bearer t" } };
    if (body !== undefined) opts.payload = body;
    const response = await s.app.inject(opts); return response;
  };

  const empty = await call("GET", "/v1/settings/provider");
  assert.deepEqual(empty.json<{ provider: unknown }>().provider, null, "на свежей базе провайдера нет");

  const bad = await call("PUT", "/v1/settings/provider", { base: "не адрес", model: "м" });
  assert.equal(bad.statusCode, 400);

  const saved = await call("PUT", "/v1/settings/provider", { base: "http://127.0.0.1:9/v1", model: "моя-модель", apiKey: "секрет" });
  assert.equal(saved.statusCode, 200);
  const readRaw = await call("GET", "/v1/settings/provider");
  const read = readRaw.json<{ provider: { base: string; model: string; hasKey: boolean } }>();
  assert.equal(read.provider.base, "http://127.0.0.1:9/v1");
  assert.equal(read.provider.hasKey, true);
  assert.ok(!saved.body.includes("секрет") && !readRaw.body.includes("секрет"), "ключ не выезжает на провод");

  // A save without apiKey keeps the stored key — screens must not erase it.
  await call("PUT", "/v1/settings/provider", { base: "http://127.0.0.1:9/v1", model: "другая" });
  const read2 = (await call("GET", "/v1/settings/provider")).json<{ provider: { model: string; hasKey: boolean } }>();
  assert.equal(read2.provider.model, "другая");
  assert.equal(read2.provider.hasKey, true, "пустое поле не затирает сохранённый ключ");

  const sessionId = (await call("POST", "/v1/sessions", { title: "настроенный" })).json<{ id: string }>().id;
  const turn = await call("POST", `/v1/sessions/${sessionId}/turn`);
  assert.equal(turn.statusCode, 200, "ход строится по сохранённому провайдеру");
  assert.ok(seen.some((line) => line.startsWith("http://127.0.0.1:9/v1|другая|секрет")));
  await s.close();
});

test("a lesson remembers its model and thinking level and the turn uses them", async () => {
  const configs: string[] = [];
  const thinking: (string | undefined)[] = [];
  const s = startServer({
    dbFile: ":memory:",
    token: "t",
    makeTransport: (config) => {
      configs.push(config.model);
      return {
        label: "fake",
        describe: () => ({ endpoint: config.base, model: config.model, keyPresent: false }),
        chat: (request) => {
          thinking.push(request.thinking);
          return Promise.resolve({ text: "сказано", toolCalls: [], stop: "stop", model: config.model, usage: { input: 1, output: 1 } });
        },
      };
    },
  });
  const call = async (method: "GET" | "POST" | "PUT", url: string, body?: Record<string, unknown>) => {
    const opts: InjectOptions = { method, url, headers: { authorization: "Bearer t" } };
    if (body !== undefined) opts.payload = body;
    const response = await s.app.inject(opts); return response;
  };
  await call("PUT", "/v1/settings/provider", { base: "http://127.0.0.1:9/v1", model: "базовая" });
  const sessionId = (await call("POST", "/v1/sessions", { title: "урок" })).json<{ id: string }>().id;

  const set = await call("POST", `/v1/sessions/${sessionId}/model`, { model: "выбранная", thinking: "off" });
  assert.deepEqual(set.json<{ model: string; thinking: string; preset: string | null }>(), { model: "выбранная", thinking: "off", preset: null });

  const wrong = await call("POST", `/v1/sessions/${sessionId}/model`, { thinking: "как-то-так" });
  assert.equal(wrong.statusCode, 400, "неизвестный уровень думать не принимается");

  const turn = await call("POST", `/v1/sessions/${sessionId}/turn`);
  assert.equal(turn.statusCode, 200);
  assert.equal(configs.at(-1), "выбранная", "урок учится выбранной моделью, не базовой");
  assert.equal(thinking.at(-1), "off", "уровень думать доехает до транспорта");
  await s.close();
});

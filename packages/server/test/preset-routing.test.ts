// Пресет урока: «этот мозг для этого урока». Транспорт строится из пресета,
// который назвал урок, и цена в строке стоимости comes from that preset too.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LightMyRequestResponse } from "fastify";
import { scriptedTransport, type Transport } from "@lth/models";
import type { ProviderConfig } from "@lth/data";
import { startServer } from "../src/index.ts";

function server(options: { makeTransport?: (config: ProviderConfig) => Transport } = {}) {
  const s = startServer({ dbFile: ":memory:", token: "t", ...options });
  const call = (
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> =>
    s.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${s.token}` },
      ...(body === undefined ? {} : { payload: body }),
    });
  return { s, call };
}

const preset = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "prv_aaaaaa",
  name: "Домашний",
  base: "http://192.168.1.114:9999/v1",
  model: "qwen-strong",
  ...over,
});

test("a lesson that names a preset runs on it and is priced by it", async () => {
  const seen: ProviderConfig[] = [];
  const { s, call } = server({
    makeTransport: (config) => {
      seen.push(config);
      return scriptedTransport([{ text: "ok", usage: { input: 1000, output: 500 }, stop: "stop" }]);
    },
  });
  await call("PUT", "/v1/providers", {
    active: "prv_aaaaaa",
    presets: [
      preset({ apiKey: "k-A", priceIn: 1, priceOut: 2 }),
      preset({ id: "prv_bbbbbb", name: "Облако", base: "https://cloud.example/v1", model: "brain-b", apiKey: "k-B", priceIn: 10, priceOut: 20 }),
    ],
  });
  const created = await call("POST", "/v1/sessions", { title: "на своём мозге" });
  const id = created.json<{ id: string }>().id;
  const picked = await call("POST", `/v1/sessions/${id}/model`, { model: "brain-b", thinking: null, preset: "prv_bbbbbb" });
  assert.equal(picked.statusCode, 200);
  assert.equal(picked.json<{ preset: string | null }>().preset, "prv_bbbbbb");
  const turn = await call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);
  const teacher = seen[seen.length - 1]!;
  assert.equal(teacher.base, "https://cloud.example/v1", "урок идёт на базу выбранного пресета");
  assert.equal(teacher.model, "brain-b");
  assert.equal(teacher.apiKey, "k-B", "ключ тоже своего пресета");
  const cost = turn.json<{ cost: { in: number; out: number } | null }>().cost!;
  // 1000 input × $10/1M + 500 output × $20/1M — цифры пресета B, не активного A
  assert.equal(cost.in, 0.01);
  assert.equal(cost.out, 0.01);
  await s.close();
});

test("a preset that does not exist is refused at the gate", async () => {
  const { s, call } = server({ makeTransport: () => scriptedTransport([{ text: "ok", stop: "stop" }]) });
  await call("PUT", "/v1/providers", { active: "prv_aaaaaa", presets: [preset()] });
  const created = await call("POST", "/v1/sessions", { title: "опечатка" });
  const id = created.json<{ id: string }>().id;
  const bad = await call("POST", `/v1/sessions/${id}/model`, { model: null, thinking: null, preset: "prv_zzzzzz" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json<{ code: string }>().code, "preset_unknown");
  await s.close();
});

test("when the named preset is deleted the lesson falls back to the active one", async () => {
  const seen: ProviderConfig[] = [];
  const { s, call } = server({
    makeTransport: (config) => {
      seen.push(config);
      return scriptedTransport([{ text: "ok", stop: "stop" }]);
    },
  });
  await call("PUT", "/v1/providers", {
    active: "prv_aaaaaa",
    presets: [preset(), preset({ id: "prv_bbbbbb", base: "https://cloud.example/v1", model: "brain-b" })],
  });
  const created = await call("POST", "/v1/sessions", { title: "после удаления" });
  const id = created.json<{ id: string }>().id;
  await call("POST", `/v1/sessions/${id}/model`, { model: "brain-b", thinking: null, preset: "prv_bbbbbb" });
  // PUT replaces the whole list — B leaves the world
  await call("PUT", "/v1/providers", { active: "prv_aaaaaa", presets: [preset()] });
  const turn = await call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200, "урок не молчит из-за несуществующего пресета");
  assert.equal(seen[seen.length - 1]!.base, "http://192.168.1.114:9999/v1");
  await s.close();
});


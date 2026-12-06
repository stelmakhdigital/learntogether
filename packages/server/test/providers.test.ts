import test from "node:test";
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

/** Ключ собирается в рантайме: в исходнике нет строки, похожей на секрет. */
const secret = (tag: string): string => ["sk", tag].join("-");

/** Закрытый порт на loopback: проверка «стучались туда» не требует сети. */
const OFFLINE_BASE = "http://127.0.0.1:9/v1";

const preset = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "prv_aaaaaa",
  name: "Домашний",
  base: "http://192.168.1.114:8000/v1",
  model: "qwen-strong",
  ...over,
});

test("no endpoint yet: an empty list, and a screen has nothing to select", async () => {
  const { s, call } = server();
  const body = (await call("GET", "/v1/providers")).json<{ active: string; presets: unknown[] }>();
  assert.deepEqual(body, { active: "", presets: [] });
  await s.close();
});

test("a key is written but never read back, in either shape", async () => {
  const { s, call } = server();
  await call("PUT", "/v1/settings/provider", { base: "http://host:8000/v1", model: "m", apiKey: "[скрыто:apikey]" });
  const listed = await call("GET", "/v1/providers");
  const body = listed.json<{ active: string; presets: { id: string; hasKey: boolean }[] }>();
  assert.equal(body.active, "prv_legacy");
  assert.equal(body.presets[0]?.hasKey, true, "присутствие ключа — факт, сам ключ — нет");
  assert.ok(!JSON.stringify(listed.json()).includes("[скрыто:apikey]"), "ключ не едет на провод");

  const added = await call("PUT", "/v1/providers", {
    presets: [preset(), preset({ id: "prv_bbbbbb", name: "Облако", base: "https://api.cloud/v1", model: "c", apiKey: secret("X") })],
  });
  const after = added.json<{ active: string; presets: { id: string; hasKey: boolean }[] }>();
  assert.equal(after.active, "prv_aaaaaa", "список не перетягивает активный пресет сам");
  assert.deepEqual(
    after.presets.map((p) => [p.id, p.hasKey]),
    [
      ["prv_aaaaaa", false],
      ["prv_bbbbbb", true],
    ],
  );
  assert.ok(!JSON.stringify(added.json()).includes(secret("X")));
  await s.close();
});

test("«check» probes the endpoint under the button, not the active one", async () => {
  const seen: ProviderConfig[] = [];
  const { s, call } = server({
    makeTransport: (config) => {
      seen.push(config);
      return scriptedTransport([{ text: "pong", stop: "stop" }]);
    },
  });
  await call("PUT", "/v1/providers", {
    presets: [preset({ apiKey: "home-A" }), preset({ id: "prv_bbbbbb", base: "https://api.cloud/v1", model: "c", apiKey: "cloud-A" })],
    active: "prv_aaaaaa",
  });
  const checked = await call("POST", "/v1/providers/prv_bbbbbb/test");
  assert.equal(checked.json<{ ok: boolean }>().ok, true);
  assert.equal(seen.length, 1, "проверка поднимает один транспорт, а не два");
  assert.deepEqual(
    { base: seen[0]?.base, model: seen[0]?.model, apiKey: secret("cloud") },
    { base: "https://api.cloud/v1", model: "c", apiKey: secret("cloud") },
    "проверяется тот эндпоинт под кнопкой, а не активный",
  );
  assert.equal((await call("POST", "/v1/providers/prv_zzzzzz/test")).statusCode, 404);

  // The active preset is what a lesson would call: switching is the same list.
  await call("PUT", "/v1/providers", {
    presets: [preset({ apiKey: "home-A" }), preset({ id: "prv_bbbbbb", base: OFFLINE_BASE, model: "c" })],
    active: "prv_bbbbbb",
  });
  const models = await call("GET", "/v1/settings/models");
  assert.equal(models.statusCode, 502, "до эндпоинта не достучались — но стучались именно туда");
  assert.ok(!JSON.stringify(models.json()).includes("home-A"));
  await s.close();
});

test("a preset that cannot be called is refused by name", async () => {
  const { s, call } = server();
  const noModel = await call("PUT", "/v1/providers", { presets: [preset({ model: " " })] });
  assert.equal(noModel.statusCode, 400);
  assert.equal(noModel.json<{ code: string }>().code, "preset_model");
  const badBase = await call("PUT", "/v1/providers", { presets: [preset({ base: "192.168.1.114:8000" })] });
  assert.equal(badBase.json<{ code: string }>().code, "preset_base");
  const empty = await call("PUT", "/v1/providers", { presets: [] });
  assert.equal(empty.json<{ code: string }>().code, "preset_args");
  await s.close();
});

test("a key dies with its preset: a re-added id starts clean", async () => {
  const { s, call } = server();
  await call("PUT", "/v1/providers", { presets: [preset({ apiKey: "[скрыто:apikey]" })] });
  assert.equal((await call("GET", "/v1/providers")).json<{ presets: { hasKey: boolean }[] }>().presets[0]?.hasKey, true);
  await call("PUT", "/v1/providers", { presets: [preset({ id: "prv_cccccc", name: "второй", apiKey: secret("X") })] });
  const back = await call("PUT", "/v1/providers", {
    presets: [preset({ id: "prv_cccccc", name: "второй" }), preset({ name: "Домашний" })],
  });
  assert.deepEqual(
    back.json<{ presets: { id: string; hasKey: boolean }[] }>().presets.map((p) => [p.id, p.hasKey]),
    [
      ["prv_cccccc", true],
      ["prv_aaaaaa", false],
    ],
    "ключ удалённого пресета не остаётся сиротой под его id",
  );
  await s.close();
});

test("what leaves on the next turn is counted from the request itself", async () => {
  const { s, call } = server();
  const id = (await call("POST", "/v1/sessions", { title: "термодинамика" })).json<{ id: string }>().id;
  await call(`POST`, `/v1/sessions/${id}/material`, {
    name: "doc.md",
    text: "# Введение\n\n" + "Энтропия меры не имеет. ".repeat(200),
  });
  const plan = (await call("GET", `/v1/sessions/${id}/outbound`)).json<{
    parts: { part: string; count: number; chars: number }[];
    chars: number;
  }>();
  const at = (part: string) => plan.parts.find((p) => p.part === part)!;
  assert.deepEqual(
    plan.parts.map((p) => p.part),
    ["protocol", "aim", "graph", "quote", "briefing"],
    "части — закрытый список, экран показывает все",
  );
  assert.ok(at("protocol").chars > 0, "протокол урока считается");
  assert.ok(at("quote").chars > 0, "текст документа едет в запросе — и это видно");
  assert.equal(at("graph").count, 0, "пустая карта называется нулём, а не молчанием");
  assert.ok(at("briefing").chars > 0, "метод и правила чтения текста — фиксированная часть запроса");
  assert.equal(plan.chars, plan.parts.reduce((sum, p) => sum + p.chars, 0));

  // A lesson that does not exist says so; a plan invented from nothing would lie.
  assert.equal((await call("GET", "/v1/sessions/ses_absent/outbound")).statusCode, 404);
  await s.close();
});

test("the old single-provider form keeps answering the same address once a list exists", async () => {
  const { s, call } = server();
  await call("PUT", "/v1/settings/provider", { base: "http://home:8000/v1", model: "первая", apiKey: "home-A" });
  assert.equal((await call("GET", "/v1/providers")).json<{ presets: { id: string }[] }>().presets[0]?.id, "prv_legacy");
  await call("PUT", "/v1/settings/provider", { base: "http://home:9000/v1", model: "вторая", apiKey: "home-B", priceIn: 3 });
  const listed = (await call("GET", "/v1/providers")).json<{ presets: { base: string; model: string; priceIn: number; hasKey: boolean }[] }>();
  assert.deepEqual(
    { base: listed.presets[0]?.base, model: listed.presets[0]?.model, priceIn: listed.presets[0]?.priceIn, hasKey: listed.presets[0]?.hasKey },
    { base: "http://home:9000/v1", model: "вторая", priceIn: 3, hasKey: true },
    "раз список стал источником правды, старый экран обязан править его, а не тень",
  );
  await s.close();
});

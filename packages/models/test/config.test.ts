import test from "node:test";
import assert from "node:assert/strict";
import { configFromEnv, describeModel, scriptedTransport } from "../src/index.ts";

test("endpoint config is read from the environment or refused with the variable named", () => {
  const config = configFromEnv({
    LLM_BASE_URL: "http://127.0.0.1:8000/v1/",
    LLM_MODEL: " qwen ",
    LLM_API_KEY: "sekret",
    LLM_TIMEOUT_MS: "1500",
  });
  assert.equal(config.baseUrl, "http://127.0.0.1:8000/v1");
  assert.equal(config.model, "qwen");
  assert.equal(config.apiKey, "sekret");
  assert.equal(config.timeoutMs, 1500);

  assert.throws(() => configFromEnv({ LLM_MODEL: "qwen" }), /LLM_BASE_URL/);
  assert.throws(() => configFromEnv({ LLM_BASE_URL: "localhost:8000", LLM_MODEL: "qwen" }), /http или https/);
  assert.throws(() => configFromEnv({ LLM_BASE_URL: "вообще не адрес", LLM_MODEL: "qwen" }), /не адрес/);
  assert.throws(() => configFromEnv({ LLM_BASE_URL: "ftp://x/v1", LLM_MODEL: "qwen" }), /http или https/);
  assert.throws(() => configFromEnv({ LLM_BASE_URL: "http://x/v1" }), /LLM_MODEL/);
  assert.throws(() => configFromEnv({ LLM_BASE_URL: "http://x/v1", LLM_MODEL: "q", LLM_TIMEOUT_MS: "много" }), /LLM_TIMEOUT_MS/);
});

test("an empty api key means no key, not an empty one", () => {
  const config = configFromEnv({ LLM_BASE_URL: "http://x/v1", LLM_MODEL: "q", LLM_API_KEY: "   " });
  assert.equal(config.apiKey, undefined);
  assert.equal(describeModel(config).keyPresent, false);
});

test("what we show about the endpoint never contains the key", () => {
  const described = describeModel({
    baseUrl: "https://cloud.example/v1",
    model: "qwen",
    apiKey: "sekret",
    timeoutMs: 1000,
  });
  assert.deepEqual(described, { endpoint: "https://cloud.example/v1", model: "qwen", keyPresent: true });
  assert.doesNotMatch(JSON.stringify(described), /sekret/);
});

test("a scripted model answers in order, records the questions and says when it is out", async () => {
  const model = scriptedTransport(["первый", { text: "второй", usage: { input: 3, output: 4, cacheRead: 1 } }]);
  const first = await model.chat({ messages: [{ role: "user", content: "а" }] });
  assert.equal(first.text, "первый");
  assert.equal(first.usage, null);

  const second = await model.chat({ messages: [{ role: "user", content: "б" }] });
  assert.deepEqual(second.usage, { input: 3, output: 4, cacheRead: 1 });
  assert.equal(model.asked.length, 2);
  assert.equal(model.asked[1]?.messages[0]?.content, "б");

  await assert.rejects(() => model.chat({ messages: [] }), /подставная модель отвечала 2 раз/);
});

test("a scripted model records every request it is given", async () => {
  const model = scriptedTransport(["ok"]);
  await model.chat({ messages: [{ role: "system", content: "s" }], model: "cheap", temperature: 0 });
  assert.equal(model.asked[0]?.model, "cheap");
  assert.equal(model.asked[0]?.temperature, 0);
});

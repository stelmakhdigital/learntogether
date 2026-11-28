import test from "node:test";
import assert from "node:assert/strict";
import { openAiCompatible, type ModelConfig } from "../src/index.ts";
import { json, withServer } from "./helpers.ts";

function config(baseUrl: string, over: Partial<ModelConfig> = {}): ModelConfig {
  return { baseUrl, model: "qwen-test", apiKey: undefined, timeoutMs: 5000, ...over };
}

test("the request names the model and the transcript, the reply keeps the reported usage", async () => {
  let captured: { auth: string | undefined; body: Record<string, unknown> | undefined } = {
    auth: undefined,
    body: undefined,
  };
  await withServer(
    (req, body, res) => {
      captured = { auth: req.headers.authorization, body: JSON.parse(body) as Record<string, unknown> };
      json(res, 200, {
        model: "qwen-test-1",
        choices: [{ message: { content: "  держим  " }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } },
      });
    },
    async (url) => {
      const model = openAiCompatible(config(url, { apiKey: "k" }));
      assert.equal(model.label, `qwen-test @ ${url}`);
      const reply = await model.chat({ messages: [{ role: "user", content: "привет" }], maxTokens: 50, temperature: 0.2 });

      assert.equal(captured.auth, "Bearer k");
      assert.equal(captured.body?.stream, false);
      assert.equal(captured.body?.model, "qwen-test");
      assert.equal(captured.body?.max_tokens, 50);
      assert.equal(captured.body?.temperature, 0.2);
      assert.deepEqual(captured.body?.messages, [{ role: "user", content: "привет" }]);
      assert.equal(reply.text, "  держим  ");
      assert.equal(reply.stop, "stop");
      assert.equal(reply.model, "qwen-test-1");
      assert.deepEqual(reply.usage, { input: 100, output: 20, cacheRead: 60 });
    },
  );
});

test("usage the endpoint did not report stays absent instead of becoming zeros", async () => {
  await withServer(
    (_req, _body, res) => json(res, 200, { choices: [{ message: { content: "ок" } }] }),
    async (url) => {
      const reply = await openAiCompatible(config(url)).chat({ messages: [] });
      assert.equal(reply.usage, null);
      assert.equal(reply.stop, null);
    },
  );
});

test("a server error is reported as the endpoint's own answer", async () => {
  await withServer(
    (_req, _body, res) => json(res, 500, { error: { message: "CUDA out of memory" } }),
    async (url) => {
      await assert.rejects(
        () => openAiCompatible(config(url)).chat({ messages: [] }),
        (error: Error) => /ответила 500/.test(error.message) && /CUDA out of memory/.test(error.message),
      );
    },
  );
});

test("an endpoint answering with something that is not JSON says so", async () => {
  await withServer(
    (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>502 Bad Gateway</body></html>");
    },
    async (url) => {
      await assert.rejects(() => openAiCompatible(config(url)).chat({ messages: [] }), /не JSON/);
    },
  );
});

test("an endpoint that returns no text is an error, not an empty lesson step", async () => {
  await withServer(
    (_req, _body, res) => json(res, 200, { choices: [] }),
    async (url) => {
      await assert.rejects(() => openAiCompatible(config(url)).chat({ messages: [] }), /не вернула текста/);
    },
  );
});

test("a dead endpoint fails fast and names the address", async () => {
  let port = 0;
  await withServer(
    (_req, _body, res) => json(res, 200, { choices: [{ message: { content: "ок" } }] }),
    async (url, number) => {
      port = number;
      await openAiCompatible(config(url)).chat({ messages: [] });
    },
  );
  const started = performance.now();
  await assert.rejects(
    () => openAiCompatible(config(`http://127.0.0.1:${port}/v1`)).chat({ messages: [] }),
    (error: Error) => /эндпоинт не отвечает/.test(error.message) && error.message.includes(`127.0.0.1:${port}`),
  );
  assert.ok(performance.now() - started < 3000, "мёртвый адрес не должен держать урок");
});

test("a silent endpoint is cut off and the timeout is named", async () => {
  await withServer(
    () => {
      /* никогда не отвечаем */
    },
    async (url) => {
      await assert.rejects(
        () => openAiCompatible(config(url, { timeoutMs: 60 })).chat({ messages: [] }),
        /нет ответа за 60 мс/,
      );
    },
  );
});

test("the caller can stop a request in flight", async () => {
  await withServer(
    () => {
      /* висит до отмены */
    },
    async (url) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      await assert.rejects(
        () => openAiCompatible(config(url)).chat({ messages: [], signal: controller.signal }),
        /запрос остановлен по команде/,
      );
    },
  );
});

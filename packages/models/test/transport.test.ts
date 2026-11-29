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

test("an endpoint that returns neither text nor a call is an error, not an empty lesson step", async () => {
  await withServer(
    (_req, _body, res) => json(res, 200, { choices: [] }),
    async (url) => {
      await assert.rejects(() => openAiCompatible(config(url)).chat({ messages: [] }), /ни текста, ни вызова/);
    },
  );
});

test("tools are offered with their schema, a call arrives without any prose", async () => {
  let body: Record<string, unknown> | undefined;
  await withServer(
    (_req, raw, res) => {
      body = JSON.parse(raw) as Record<string, unknown>;
      json(res, 200, {
        choices: [
          {
            message: {
              content: "",
              tool_calls: [{ id: "call_1", function: { name: "goal_set", arguments: '{"aim":"энтропия","readyWhen":"сформулирует"}' } }],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 300, completion_tokens: 12 },
      });
    },
    async (url) => {
      const reply = await openAiCompatible(config(url)).chat({
        messages: [{ role: "user", content: "начинаем" }],
        tools: [{ name: "goal_set", description: "записать цель", parameters: { type: "object" } }],
      });

      const tools = body?.tools as Record<string, unknown>[] | undefined;
      assert.deepEqual(tools?.[0], {
        type: "function",
        function: { name: "goal_set", description: "записать цель", parameters: { type: "object" } },
      });
      assert.equal(body?.tool_choice, "auto");
      assert.equal(reply.text, "");
      assert.deepEqual(reply.toolCalls, [{ id: "call_1", name: "goal_set", args: { aim: "энтропия", readyWhen: "сформулирует" } }]);
      assert.equal(reply.stop, "tool_calls");
    },
  );
});

test("arguments the model sent as broken JSON are kept, not invented", async () => {
  await withServer(
    (_req, _raw, res) =>
      json(res, 200, {
        choices: [{ message: { content: "сейчас", tool_calls: [{ id: "c", function: { name: "plan_add", arguments: "{aim:" } }] } }],
      }),
    async (url) => {
      const reply = await openAiCompatible(config(url)).chat({ messages: [] });
      assert.deepEqual(reply.toolCalls, [{ id: "c", name: "plan_add", args: { __unparsable: "{aim:" } }]);
    },
  );
});

test("the transcript carries calls and answers back to the endpoint unchanged", async () => {
  let body: Record<string, unknown> | undefined;
  await withServer(
    (_req, raw, res) => {
      body = JSON.parse(raw) as Record<string, unknown>;
      json(res, 200, { choices: [{ message: { content: "принято" } }] });
    },
    async (url) => {
      await openAiCompatible(config(url)).chat({
        messages: [
          { role: "user", content: "ставим цель" },
          { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "goal_set", args: { aim: "a", readyWhen: "b" } }] },
          { role: "tool", toolCallId: "call_1", content: '{"ok":true}' },
        ],
      });

      assert.deepEqual(body?.messages, [
        { role: "user", content: "ставим цель" },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "goal_set", arguments: '{"aim":"a","readyWhen":"b"}' } }],
        },
        { role: "tool", tool_call_id: "call_1", content: '{"ok":true}' },
      ]);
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

function sseChunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

test("a streamed answer grows delta by delta and answers as one reply", async () => {
  const chunks = [
    sseChunk({ model: "qwen-test", choices: [{ delta: { content: "Смотри" } }] }),
    sseChunk({ model: "qwen-test", choices: [{ delta: { content: ", держим" } }] }),
    sseChunk({ model: "qwen-test", choices: [{ delta: {}, finish_reason: "stop" }] }),
    sseChunk({ model: "qwen-test", choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 2 } } }),
    "data: [DONE]\n\n",
  ];
  await withServer(
    (req, body, res) => {
      assert.match(String(JSON.parse(body).stream), /true/);
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const chunk of chunks) res.write(chunk);
      res.end();
    },
    async (url) => {
      const heard: string[] = [];
      const reply = await openAiCompatible(config(url)).chatStream!({ messages: [] }, (piece) => heard.push(piece));
      assert.deepEqual(heard, ["Смотри", ", держим"], "дельты идут по мере прихода");
      assert.equal(reply.text, "Смотри, держим", "и собираются в один ответ");
      assert.deepEqual(reply.usage, { input: 10, output: 4, cacheRead: 2 });
      assert.equal(reply.stop, "stop");
    },
  );
});

test("a streamed tool call is stitched from pieces across chunks", async () => {
  await withServer(
    (req, body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "plan_add", arguments: "{\"title\":" } }] } }] }));
      res.write(sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '\"Энтропия\"}' } }] } }] }));
      res.write(sseChunk({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_2", function: { name: "check_ask", arguments: "{}" } }] } }] }));
      res.write(sseChunk({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }));
      res.end("data: [DONE]\n\n");
    },
    async (url) => {
      const reply = await openAiCompatible(config(url)).chatStream!({ messages: [] }, () => undefined);
      assert.equal(reply.text, "");
      assert.deepEqual(reply.toolCalls, [
        { id: "call_1", name: "plan_add", args: { title: "Энтропия" } },
        { id: "call_2", name: "check_ask", args: {} },
      ]);
      assert.equal(reply.stop, "tool_calls");
    },
  );
});

test("stopping a stream mid-answer says stopped by command, naming the model", async () => {
  const controller = new AbortController();
  await withServer(
    (req, body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sseChunk({ choices: [{ delta: { content: "начало" } }] }));
      // Never end: the client aborts while the endpoint still talks.
    },
    async (url) => {
      const heard: string[] = [];
      const running = openAiCompatible(config(url)).chatStream!(
        { messages: [], signal: controller.signal },
        (piece) => {
          heard.push(piece);
          controller.abort();
        },
      );
      await assert.rejects(running, /остановлен по команде/);
      assert.deepEqual(heard, ["начало"], "дельта до обрыва успела уйти слушателю");
    },
  );
});

test("a stream that dies without an end is an error, not half a line", async () => {
  await withServer(
    (req, body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sseChunk({ choices: [{ delta: { content: "половина" } }] }));
      res.end(); // no finish_reason, no [DONE]: the connection just stops
    },
    async (url) => {
      const heard: string[] = [];
      await assert.rejects(
        openAiCompatible(config(url)).chatStream!({ messages: [] }, (piece) => heard.push(piece)),
        /модель оборвала ответ без конца/,
      );
      assert.deepEqual(heard, ["половина"], "дельты успели уйти — и всё равно это отказ");
    },
  );
});

test("a call skeleton beheaded by the cut is an error, not a silence", async () => {
  await withServer(
    (req, body, res) => {
      const skeleton = { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1" }] } }] };
      // A broken line is only a line once it ends: newline-terminated so the
      // parser counts it as unreadable, not silently ignores an untermed tail.
      const torn = 'data: {"choices": [{ "delta": {\n';
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sseChunk(skeleton));
      res.write(torn);
      res.end();
    },
    async (url) => {
      await assert.rejects(
        openAiCompatible(config(url)).chatStream!({ messages: [] }, () => undefined),
        /оборвала ответ без конца.*битых строк: 1/,
        "счётчик показывает, сколько строк не прочиталось",
      );
    },
  );
});

test("a tool-call piece without index continues the call being stitched", async () => {
  await withServer(
    (req, body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "journal" } }] } }] }));
      res.write(sseChunk({ choices: [{ delta: { tool_calls: [{ function: { arguments: "{}" } }] } }] })); // no index
      res.write(sseChunk({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }));
      res.end("data: [DONE]\n\n");
    },
    async (url) => {
      const reply = await openAiCompatible(config(url)).chatStream!({ messages: [] }, () => undefined);
      assert.equal(reply.toolCalls.length, 1, "продолжение не завелось в новый слот");
      assert.deepEqual(reply.toolCalls[0], { id: "c1", name: "journal", args: {} });
    },
  );
});

test("unreadable noise between good chunks does not kill the answer, it is counted", async () => {
  await withServer(
    (req, body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: {шум от прокси}\n\n");
      res.write(sseChunk({ choices: [{ delta: { content: "чистый текст" } }] }));
      res.write(sseChunk({ choices: [{ delta: {}, finish_reason: "stop" }] }));
      res.end("data: [DONE]\n\n");
    },
    async (url) => {
      const reply = await openAiCompatible(config(url)).chatStream!({ messages: [] }, () => undefined);
      assert.equal(reply.text, "чистый текст");
      assert.equal(reply.noise, 1, "битая строка посчитана и ушла наружу, а не проглочена");
    },
  );
});

test("include_usage is asked for by default and can be switched off for shy endpoints", async () => {
  const bodies: Record<string, unknown>[] = [];
  const end = async (streamUsage: Record<string, never> | { streamUsage: false }) => {
    await withServer(
      (req, body, res) => {
        bodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(sseChunk({ choices: [{ delta: { content: "да" } }] }));
        res.write(sseChunk({ choices: [{ delta: {}, finish_reason: "stop" }] }));
        res.end("data: [DONE]\n\n");
      },
      async (url) => {
        await openAiCompatible(config(url, streamUsage)).chatStream!({ messages: [] }, () => undefined);
      },
    );
  };
  await end({});
  await end({ streamUsage: false });
  assert.deepEqual(bodies[0]?.stream_options, { include_usage: true }, "по умолчанию usage просим");
  assert.equal("stream_options" in (bodies[1] ?? {}), false, "с выключателем поля в запросе нет");
});

test("LLM_STREAM_USAGE=0 switches the usage request off at the env edge", async () => {
  const { configFromEnv } = await import("../src/config.ts");
  const base = { LLM_BASE_URL: "http://127.0.0.1:9/v1", LLM_MODEL: "m" };
  assert.equal(configFromEnv({ ...base, LLM_STREAM_USAGE: "0" }).streamUsage, false);
  assert.equal(configFromEnv(base).streamUsage, true);
});

test("an answer delivered only in the reasoning channel is still an answer", async () => {
  await withServer(
    (_req, _body, res) =>
      json(res, 200, {
        choices: [{ message: { content: null, reasoning: '{"status":"passed","missing":[]}' }, finish_reason: "stop" }],
      }),
    async (url) => {
      const model = openAiCompatible(config(url));
      const reply = await model.chat({ messages: [{ role: "user", content: "оцени" }] });
      assert.equal(reply.text, '{"status":"passed","missing":[]}');
    },
  );
});

test("empty content and no reasoning channel stays an empty-reply error", async () => {
  await withServer(
    (_req, _body, res) => json(res, 200, { choices: [{ message: { content: null, reasoning: "" } }] }),
    async (url) => {
      const model = openAiCompatible(config(url));
      await assert.rejects(
        model.chat({ messages: [{ role: "user", content: "молчи" }] }),
        (error: Error) => /ни текста, ни вызова/.test(error.message),
      );
    },
  );
});

test("a call may ask the endpoint to answer without the thinking channel", async () => {
  let body: Record<string, unknown> | undefined;
  await withServer(
    (_req, raw, res) => {
      body = JSON.parse(raw) as Record<string, unknown>;
      json(res, 200, { choices: [{ message: { content: "ок" }, finish_reason: "stop" }] });
    },
    async (url) => {
      const model = openAiCompatible(config(url));
      await model.chat({ messages: [{ role: "user", content: "оцени" }], noThinking: true });
      assert.deepEqual(body?.chat_template_kwargs, { enable_thinking: false });
      await model.chat({ messages: [{ role: "user", content: "обычный ход" }] });
      assert.equal("chat_template_kwargs" in (body ?? {}), false, "без просьбы поле не шлём");
    },
  );
});

test("LLM_NO_THINKING=1 asks for thinking off on every request, KEEP wins", async () => {
  const bodies: Record<string, unknown>[] = [];
  await withServer(
    (_req, raw, res) => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      json(res, 200, { choices: [{ message: { content: "ок" }, finish_reason: "stop" }] });
    },
    async (url) => {
      const off = openAiCompatible(config(url, { noThinking: true }));
      await off.chat({ messages: [{ role: "user", content: "ход учителя" }] });
      assert.deepEqual(bodies[0]?.chat_template_kwargs, { enable_thinking: false }, "учитель тоже без thinking");
      const both = openAiCompatible(config(url, { noThinking: true, keepThinking: true }));
      await both.chat({ messages: [{ role: "user", content: "страховка прокси" }] });
      assert.equal("chat_template_kwargs" in (bodies[1] ?? {}), false, "KEEP_THINKING отменяет и глобальный NO_THINKING");
    },
  );
});

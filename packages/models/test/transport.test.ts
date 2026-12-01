import test from "node:test";
import assert from "node:assert/strict";
import { EmptyReplyError, ModelTimeoutError, openaiCompatible, scriptedTransport } from "../src/index.ts";

function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { "content-type": "application/json" } });
}

const wire = {
  model: "test-model",
  usage: { prompt_tokens: 120, completion_tokens: 30 },
  choices: [{ message: { content: "разберёмся", tool_calls: [] }, finish_reason: "stop" }],
};

test("the endpoint reply keeps text, usage and stop reason as reported", async () => {
  const calls: Request[] = [];
  const transport = openaiCompatible({
    baseUrl: "http://127.0.0.1:1/v1",
    model: "test-model",
    fetchImpl: (_url, init) => {
      calls.push(new Request(_url, init));
      return Promise.resolve(jsonResponse(wire));
    },
  });
  const reply = await transport.chat({ messages: [{ role: "user", content: "привет" }] });
  assert.equal(reply.text, "разберёмся");
  assert.deepEqual(reply.usage, { input: 120, output: 30 });
  assert.equal(reply.stop, "stop");
  const sent = (await calls[0]!.json()) as { model?: string; stream_options?: unknown };
  assert.equal(sent.model, "test-model");
  assert.equal(sent.stream_options, undefined, "в нестримовом запросе stream_options — отказ vLLM");
});

test("tool calls arrive parsed, unparsable arguments keep their raw form", async () => {
  const transport = openaiCompatible({
    baseUrl: "http://x/v1",
    model: "m",
    fetchImpl: () =>
      Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: "c1", function: { name: "check_ask", arguments: '{"question":"почему?"}' } },
                  { id: "c2", function: { name: "broken", arguments: "{not json" } },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
      ),
  });
  const reply = await transport.chat({ messages: [] });
  assert.equal(reply.text, "");
  assert.deepEqual(reply.toolCalls[0], { id: "c1", name: "check_ask", args: { question: "почему?" } });
  assert.deepEqual(reply.toolCalls[1]!.args, { _raw: "{not json" });
});

test("an endpoint that answers neither text nor calls is an error, not an empty turn", async () => {
  const transport = openaiCompatible({
    baseUrl: "http://x/v1",
    model: "m",
    fetchImpl: () => Promise.resolve(jsonResponse({ choices: [{ message: { content: "" }, finish_reason: "stop" }] })),
  });
  await assert.rejects(() => transport.chat({ messages: [] }), EmptyReplyError);
});

test("a silent endpoint hits its own timeout, a cut-off answer says so", async () => {
  const transport = openaiCompatible({
    baseUrl: "http://x/v1",
    model: "m",
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        (init?.signal as AbortSignal).addEventListener("abort", () => reject(new Error("aborted")));
      }),
    timeoutMs: 20,
  });
  await assert.rejects(() => transport.chat({ messages: [] }), ModelTimeoutError);

  const lengthTransport = openaiCompatible({
    baseUrl: "http://x/v1",
    model: "m",
    fetchImpl: () =>
      Promise.resolve(
        jsonResponse({ choices: [{ message: { content: "обрезано на середине" }, finish_reason: "length" }] }),
      ),
  });
  assert.equal((await lengthTransport.chat({ messages: [] })).stop, "length");
});

test("an external stop returns what was heard and says it was aborted", async () => {
  const controller = new AbortController();
  const transport = openaiCompatible({
    baseUrl: "http://x/v1",
    model: "m",
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        (init?.signal as AbortSignal).addEventListener("abort", () => reject(new Error("aborted")));
        setTimeout(() => controller.abort(), 5);
      }),
  });
  const reply = await transport.chat({ messages: [], signal: controller.signal });
  assert.equal(reply.stop, "aborted");
});

test("the scripted endpoint errors when the script runs out", async () => {
  const fake = scriptedTransport(["первый", "второй"]);
  assert.equal((await fake.chat({ messages: [] })).text, "первый");
  assert.equal((await fake.chat({ messages: [] })).text, "второй");
  await assert.rejects(() => fake.chat({ messages: [] }), /запросов больше/);
  assert.equal(fake.asked.length, 3);
});

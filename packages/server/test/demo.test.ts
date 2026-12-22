import test from "node:test";
import assert from "node:assert/strict";
import { buildDemo, demoBuilderPrompt, parseDemoPayload, parseDemoReply } from "../src/demo.ts";

test("parseDemoPayload требует заголовок и бриф", () => {
  assert.deepEqual(parseDemoPayload(JSON.stringify({ title: "Демо", brief: "покажи осциллятор" })), {
    title: "Демо",
    brief: "покажи осциллятор",
  });
  assert.throws(() => parseDemoPayload(JSON.stringify({ title: "", brief: "x" })), /нет заголовка/);
  assert.throws(() => parseDemoPayload(JSON.stringify({ title: "x" })), /нет брифа/);
});

test("parseDemoReply вытаскивает JSON из обёртки и отказывает в пустом HTML", () => {
  assert.deepEqual(parseDemoReply('```json\n{"title":"О","html":"<p>hi</p>"}\n```'), { title: "О", html: "<p>hi</p>" });
  assert.throws(() => parseDemoReply("нет json"), /не вернул JSON/);
  assert.throws(() => parseDemoReply('{"title":"О","html":"  "}'), /пустой HTML/);
});

test("промпт ретрая несёт ошибки проверки", () => {
  const fresh = demoBuilderPrompt("бриф", []);
  assert.equal(fresh.includes("не прошла headless"), false);
  const retry = demoBuilderPrompt("бриф", ["pageerror: boom"]);
  assert.ok(retry.includes("pageerror: boom"));
});

test("buildDemo чинит по ошибкам проверки и отдаёт только чистое", async () => {
  const replies = ['{"title":"О","html":"<p>bad</p>"}', '{"title":"О","html":"<p>good</p>"}'];
  let calls = 0;
  const transport = {
    label: "fake",
    describe: () => ({ endpoint: "", model: "", keyPresent: false }),
    chat: () => Promise.resolve({ text: replies[calls++] ?? "" }),
  };
  const seen: string[] = [];
  const built = await buildDemo(transport as never, { title: "О", brief: "бриф" }, (html) => {
    seen.push(html);
    return Promise.resolve(html.includes("bad") ? ["pageerror: boom"] : []);
  });
  assert.equal(built.html, "<p>good</p>");
  assert.deepEqual(seen, ["<p>bad</p>", "<p>good</p>"]);
});

test("buildDemo падает после исчерпания попыток", async () => {
  const transport = {
    label: "fake",
    describe: () => ({ endpoint: "", model: "", keyPresent: false }),
    chat: () => Promise.resolve({ text: '{"title":"О","html":"<p>bad</p>"}' }),
  };
  await assert.rejects(
    () => buildDemo(transport as never, { title: "О", brief: "бриф" }, () => Promise.resolve(["pageerror: boom"])),
    /не прошло проверку за 3 попытки/,
  );
});

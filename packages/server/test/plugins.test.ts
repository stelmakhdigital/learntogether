import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";
import { installPlugin, runPluginTool, scanPlugins } from "../src/plugins.ts";

const ECHO_MANIFEST = {
  name: "local.echo",
  version: "0.1.0",
  description: { ru: "повторяет текст", en: "echoes text" },
  entry: "worker.js",
  tool: {
    name: "echo_back",
    description: { ru: "повторить текст", en: "echo text" },
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  requires: ["lesson.read"],
};

const ECHO_WORKER = `
const { workerData, parentPort } = require("node:worker_threads");
parentPort.postMessage({ ok: true, message: "эхо: " + workerData.args.text + " [" + (workerData.ctx.phase ?? "?") + "]" });
`;

function pluginDir(manifest: unknown, worker: string): string {
  const root = mkdtempSync(join(tmpdir(), "lth-plugin-"));
  const dir = join(root, "echo");
  mkdirSync(dir);
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "worker.js"), worker);
  return dir;
}

test("a valid plugin is seen, an invalid one is not", () => {
  const good = pluginDir(ECHO_MANIFEST, ECHO_WORKER);
  const root = mkdtempSync(join(tmpdir(), "lth-plugins-"));
  mkdirSync(join(root, "broken"));
  writeFileSync(join(root, "broken", "plugin.json"), "{ это не json");
  mkdirSync(join(root, "echo"), { recursive: true });
  execFileSync("cp", ["-r", `${good}/.`, join(root, "echo")]);
  const plugins = scanPlugins(root);
  assert.equal(plugins.length, 1, "сломанный манифест не попадает в хост");
  assert.equal(plugins[0]!.manifest.name, "local.echo");
});

test("the worker answers through the host, silence and hangs become refusals", async () => {
  const dir = pluginDir(ECHO_MANIFEST, ECHO_WORKER);
  const plugin = scanPlugins(join(dir, ".."))[0]!;
  const answered = await runPluginTool(plugin, { text: "привет" }, { phase: "start" });
  assert.deepEqual(answered, { ok: true, message: "эхо: привет [start]" });

  const silent = pluginDir({ ...ECHO_MANIFEST, name: "local.silent", tool: { ...ECHO_MANIFEST.tool, name: "silent_tool" } }, "");
  const silentPlugin = scanPlugins(join(silent, ".."))[0]!;
  const lost = await runPluginTool(silentPlugin, {}, {});
  assert.equal(lost.ok, false, "молчание — отказ, не вечный ход");

  const hung = pluginDir(
    { ...ECHO_MANIFEST, name: "local.hung", tool: { ...ECHO_MANIFEST.tool, name: "hung_tool" } },
    "setInterval(() => {}, 1000);",
  );
  const hungPlugin = scanPlugins(join(hung, ".."))[0]!;
  const timeout = await runPluginTool(hungPlugin, {}, {}, 200);
  assert.equal(timeout.ok, false);
  assert.match(timeout.message, /не ответил/);
});

test("install clones by git and pins the commit; a repo without a manifest is refused", async () => {
  const source = mkdtempSync(join(tmpdir(), "lth-plugin-src-"));
  execFileSync("git", ["init", "-q", source]);
  writeFileSync(join(source, "plugin.json"), JSON.stringify(ECHO_MANIFEST));
  writeFileSync(join(source, "worker.js"), ECHO_WORKER);
  execFileSync("git", ["-C", source, "add", "."]);
  execFileSync("git", ["-C", source, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "первый"]);

  const pluginsDir = mkdtempSync(join(tmpdir(), "lth-plugins-dir-"));
  const installed = await installPlugin(pluginsDir, `file://${source}`);
  assert.match(installed.commit ?? "", /^[0-9a-f]{40}$/);
  assert.equal(scanPlugins(pluginsDir).length, 1);

  const empty = mkdtempSync(join(tmpdir(), "lth-plugin-empty-"));
  execFileSync("git", ["init", "-q", empty]);
  writeFileSync(join(empty, "readme.md"), "не плагин");
  execFileSync("git", ["-C", empty, "add", "."]);
  execFileSync("git", ["-C", empty, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "мусор"]);
  await assert.rejects(() => installPlugin(pluginsDir, `file://${empty}`), /plugin\.json/);
});

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

test("the teacher is offered the plugin tool and its answer returns to the model", async () => {
  const dir = pluginDir(ECHO_MANIFEST, ECHO_WORKER);
  const pluginsDir = join(dir, "..");
  const transport = scriptedTransport([call_("echo_back", { text: "тактика" }), "принято"]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport, pluginsDir });
  const list = (await s.app.inject({ method: "GET", url: "/v1/plugins", headers: { authorization: `Bearer ${s.token}` } })).json<{
    plugins: { tool: string; requires: string[] }[];
  }>();
  assert.deepEqual(list.plugins.map((p) => p.tool), ["echo_back"]);

  const id = (
    await s.app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: `Bearer ${s.token}` },
      payload: { title: "урок" },
    })
  ).json<{ id: string }>().id;
  const turn: LightMyRequestResponse = await call(s, "POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);
  const second = transport.asked[1]!;
  const lastMessage = JSON.stringify(second.messages.at(-1));
  assert.match(lastMessage, /эхо: тактика \[start\]/, "результат плагина дошёл до модели");
  const feed = await call(s, "GET", `/v1/sessions/${id}/events`);
  const types = feed.json<{ events: { type: string }[] }>().events.map((e) => e.type);
  assert.ok(!types.includes("tool_failed"), "вызов прошёл по правам");
  await s.close();
});

async function call(s: { app: { inject: (o: InjectOptions) => Promise<LightMyRequestResponse> }; token: string }, method: "GET" | "POST", url: string) {
  return await s.app.inject({ method, url, headers: { authorization: `Bearer ${s.token}` } });
}

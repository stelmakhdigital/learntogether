import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The api lives on its own port, and vite runs two servers: `server` for dev and
// `preview` for the built interface. Options of one are not inherited by the
// other: a preview without a proxy asks /v1 of its own static handler, gets a
// 404, and the map opens empty. That reads to the learner as «the graph failed
// to load» and to us as a data bug, so the config is checked, not assumed.
const config = readFileSync(fileURLToPath(new URL("../vite.config.ts", import.meta.url)), "utf8");

test("both vite servers know where the api lives", () => {
  assert.match(config, /server:\s*\{[^}]*proxy: API_PROXY/, "dev проксирует api");
  assert.match(config, /preview:\s*\{[^}]*proxy: API_PROXY/, "preview проксирует тем же списком");
  assert.match(config, /"\/v1": "http:\/\/127\.0\.0\.1:8789"/, "адрес — тот же, что у dev-пары");
});

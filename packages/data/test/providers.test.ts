import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { listProviders, migrate, openDb, providerKey, saveProviders, setProvider, setProviderKey } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));
const db = () => {
  const handle = openDb(":memory:");
  migrate(handle, MIGRATIONS, ":memory:");
  return handle;
};

test("no endpoint saved is an empty list, not a broken one", () => {
  const handle = db();
  assert.deepEqual(listProviders(handle), { active: "", presets: [] });
  assert.equal(providerKey(handle, "prv_aaaaaa"), "");
});

test("the single saved provider becomes a preset on read", () => {
  const handle = db();
  setProvider(handle, {
    base: "http://192.168.1.114:8000/v1",
    model: "qwen-strong",
    cheap: "qwen-quick",
    apiKey: "[скрыто:apikey]",
    priceIn: 1,
    priceOut: 2,
  });
  const list = listProviders(handle);
  assert.equal(list.presets.length, 1);
  assert.equal(list.active, "prv_legacy");
  assert.deepEqual(
    { ...list.presets[0] },
    {
      id: "prv_legacy",
      name: "qwen-strong",
      base: "http://192.168.1.114:8000/v1",
      model: "qwen-strong",
      cheap: "qwen-quick",
      priceIn: 1,
      priceOut: 2,
    },
  );
  // The old row is the only place that key was, so the preset borrows it.
  assert.equal(providerKey(handle, "prv_legacy"), "[скрыто:apikey]");
});

test("keys live per preset; writing one never touches another", () => {
  const handle = db();
  setProvider(handle, { base: "http://a/v1", model: "m", cheap: "", apiKey: "[скрыто:apikey]", priceIn: 0, priceOut: 0 });
  saveProviders(handle, {
    active: "prv_aaaaaa",
    presets: [
      { id: "prv_aaaaaa", name: "дом", base: "http://a/v1", model: "m", cheap: "", priceIn: 0, priceOut: 0 },
      { id: "prv_bbbbbb", name: "облако", base: "https://api.cloud/v1", model: "c", cheap: "", priceIn: 0, priceOut: 0 },
    ],
  });
  setProviderKey(handle, "prv_bbbbbb", "sk-cloud");
  // An explicit key wins over the borrowed legacy one.
  assert.equal(providerKey(handle, "prv_bbbbbb"), "sk-cloud");
  assert.equal(providerKey(handle, "prv_legacy"), "[скрыто:apikey]");
  // null leaves the key alone (an empty form field), "" clears it (an explicit act).
  setProviderKey(handle, "prv_bbbbbb", null);
  assert.equal(providerKey(handle, "prv_bbbbbb"), "sk-cloud");
  setProviderKey(handle, "prv_bbbbbb", "");
  assert.equal(providerKey(handle, "prv_bbbbbb"), "");
});

test("a broken document does not hide the endpoint that works", () => {
  const handle = db();
  setProvider(handle, { base: "http://a/v1", model: "m", cheap: "", apiKey: "", priceIn: 0, priceOut: 0 });
  handle.prepare("insert into setting (key, value, updated_at) values ('providers', 'не json', 'now')").run();
  assert.equal(listProviders(handle).presets[0]?.base, "http://a/v1", "реликтовый адрес виден, хотя список битый");
});

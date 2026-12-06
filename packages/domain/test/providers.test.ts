import test from "node:test";
import assert from "node:assert/strict";
import {
  isBaseUrl,
  outboundPlan,
  OUTBOUND_PARTS,
  parsePreset,
  parseProviderList,
  PRESET_LIMIT,
  presetError,
} from "../src/index.ts";

const good = { id: "prv_aaaaaa", name: "Домашний", base: "http://192.168.1.114:8000/v1", model: "qwen" };

test("a preset is only kept when it can actually be called", () => {
  assert.deepEqual(parsePreset(good), { ...good, name: "Домашний", cheap: "", priceIn: 0, priceOut: 0 });
  // An id we did not mint is somebody's typo: the shape is ours, not free text.
  assert.equal(parsePreset({ ...good, id: "evil" }), null);
  assert.equal(parsePreset({ id: "prv_aaaaaa", name: "без адреса", base: "", model: "qwen" }), null);
  assert.equal(parsePreset({ ...good, model: "" }), null);
  // A name is a nicety: the model name answers when it is missing.
  assert.equal(parsePreset({ ...good, name: "   " })?.name, "qwen");
});

test("a stored list reads back whole or entry by entry, never half-applied", () => {
  const list = parseProviderList({ active: "prv_bbbbbb", presets: [good, { ...good, id: "prv_bbbbbb", model: "cheap" }, good, "мусор", 7] });
  assert.deepEqual(list.presets.map((p) => p.id), ["prv_aaaaaa", "prv_bbbbbb"]);
  assert.equal(list.active, "prv_bbbbbb");

  // Active pointing at a dropped entry would strand every call: fall back.
  const orphan = parseProviderList({ active: "prv_zzzzzz", presets: [good] });
  assert.equal(orphan.active, "prv_aaaaaa");
  assert.deepEqual(parseProviderList(null), { active: "", presets: [] });
  assert.deepEqual(parseProviderList({ presets: "не список" }), { active: "", presets: [] });

  // The cap is a rule, not a comment: past it the list stops growing.
  const many = parseProviderList({
    active: "prv_aaaaaa",
    presets: Array.from({ length: PRESET_LIMIT + 5 }, (_, i) => ({ ...good, id: `prv_${String(i).padStart(6, "0")}` })),
  });
  assert.equal(many.presets.length, PRESET_LIMIT);
});

test("an address with credentials in it is not an address", () => {
  assert.equal(isBaseUrl("https://api.example.com/v1"), true);
  assert.equal(isBaseUrl("http://localhost:8000"), true);
  assert.equal(isBaseUrl("192.168.1.114:8000"), false, "без схемы — не URL");
  assert.equal(isBaseUrl("https://user:pass@host/v1"), false, "ключ в адресе утекает в лог");
  assert.equal(isBaseUrl("https://host/v1 path"), false);
  assert.equal(isBaseUrl(""), false);
});

test("why a preset cannot be saved is a code, not a sentence", () => {
  assert.equal(presetError({ name: "Домашний", base: "http://host:8000/v1", model: "qwen" }), null);
  assert.equal(presetError({ name: "  ", base: "http://host:8000/v1", model: "qwen" }), "name");
  assert.equal(presetError({ name: "х".repeat(60), base: "http://host:8000/v1", model: "qwen" }), "name");
  assert.equal(presetError({ name: "до", base: "ftp://host", model: "qwen" }), "base");
  assert.equal(presetError({ name: "до", base: "http://host", model: " " }), "model");
});

test("what leaves is named part by part, zeros included", () => {
  const plan = outboundPlan({
    protocolEvents: 3,
    protocolChars: 120,
    aim: "понять энтропию",
    graphNodes: 4,
    graphEdges: 2,
    graphChars: 80,
    quoteChars: 0,
    briefingChars: 500,
  });
  assert.deepEqual(plan.parts.map((p) => p.part), [...OUTBOUND_PARTS]);
  const at = (part: string) => plan.parts.find((p) => p.part === part)!;
  assert.deepEqual(at("protocol"), { part: "protocol", count: 3, chars: 120 });
  assert.deepEqual(at("aim"), { part: "aim", count: 1, chars: "понять энтропию".length });
  // Nodes and edges ride together: one number for «the map» is what the map is.
  assert.deepEqual(at("graph"), { part: "graph", count: 6, chars: 80 });
  // An empty line is a promise («the document text is not in this call»), not a gap.
  assert.deepEqual(at("quote"), { part: "quote", count: 0, chars: 0 });
  assert.equal(plan.chars, 120 + "понять энтропию".length + 80 + 500);
});

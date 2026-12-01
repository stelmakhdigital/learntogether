import test from "node:test";
import assert from "node:assert/strict";
import { keyAction } from "../src/lib/keys.ts";

const el = (shape: { tagName?: string; isContentEditable?: boolean }): EventTarget =>
  shape as unknown as EventTarget;

test("typing wins: a shortcut is not what a field receives", () => {
  assert.equal(keyAction({ key: "?", target: el({ tagName: "INPUT" }) }), null);
  assert.equal(keyAction({ key: "n", target: el({ tagName: "TEXTAREA" }) }), null);
  assert.equal(keyAction({ key: "n", target: el({ isContentEditable: true }) }), null);
});

test("send rides the modifier, help and new stand alone", () => {
  assert.equal(keyAction({ key: "Enter", ctrlKey: true, target: el({ tagName: "TEXTAREA" }) }), "send");
  assert.equal(keyAction({ key: "Enter", metaKey: true, target: el({ tagName: "INPUT" }) }), "send");
  assert.equal(keyAction({ key: "Enter", target: el({ tagName: "BODY" }) }), null);
  assert.equal(keyAction({ key: "?", target: el({ tagName: "BODY" }) }), "help");
  assert.equal(keyAction({ key: "n", target: el({ tagName: "BODY" }) }), "new");
  assert.equal(keyAction({ key: "n", ctrlKey: true, target: el({ tagName: "BODY" }) }), null, "ctrl+n — право браузера");
});

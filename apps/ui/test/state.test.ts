import test from "node:test";
import assert from "node:assert/strict";
import { begin, failed, kindOf, loaded, type Load } from "../src/state.ts";

type Row = { id: string };
const rows: Row[] = [{ id: "a" }, { id: "b" }];

test("an idle screen is not an empty screen", () => {
  assert.equal(kindOf({ status: "idle" } as Load<Row>), "idle");
  assert.equal(kindOf(loaded([])), "empty");
  assert.equal(kindOf(loaded(rows)), "ready");
});

test("a failed refresh keeps the rows that are actually on disk", () => {
  const ready = loaded(rows);
  const loading = begin(ready);
  assert.equal(kindOf(loading), "stale");
  assert.deepEqual(loading.status === "loading" ? loading.stale : null, rows);

  const error = failed("сервер молчит", loading);
  assert.equal(kindOf(error), "stale");
  assert.deepEqual(error.status === "error" ? error.stale : null, rows);
  assert.equal(error.status === "error" ? error.message : "", "сервер молчит");
});

test("a first load that fails says error and shows nothing rather than rows", () => {
  const loading = begin();
  assert.equal(kindOf(loading), "loading");
  const error = failed("сервер молчит", loading);
  assert.equal(kindOf(error), "error");
  assert.deepEqual(error.status === "error" ? error.stale : ["нет"], null);
});

test("refresh after a failure still remembers the previous good rows", () => {
  const first = failed("сбой", loaded(rows));
  const again = begin(first);
  assert.deepEqual(again.status === "loading" ? again.stale : null, rows);
});

test("idle cannot carry stale rows", () => {
  const idle: Load<Row> = { status: "idle" };
  assert.equal(kindOf(idle), "idle");
  assert.equal(failed("сбой", idle).status, "error");
});

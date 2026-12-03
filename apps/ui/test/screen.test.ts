import test from "node:test";
import assert from "node:assert/strict";
import { loadFailed, startLoad, type Screen } from "../src/lib/sessions.ts";
import type { SessionRow } from "../src/api.ts";

const rows: SessionRow[] = [
  {
    id: "a", title: "Энтропия", updated_at: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00Z",
    phase: "teaching", kind: "teach", waiting: 0,
  },
];
const ready: Screen = { kind: "ready", sessions: rows };

test("a refresh over visible rows never goes back to loading", () => {
  assert.deepEqual(startLoad(ready), ready);
  assert.deepEqual(startLoad({ kind: "loading" }), { kind: "loading" });
});

test("a failed refresh keeps the rows and says the list is stale", () => {
  assert.deepEqual(loadFailed(ready, "offline"), { kind: "ready", sessions: rows, stale: "offline" });
  assert.deepEqual(loadFailed(ready, "auth"), { kind: "ready", sessions: rows, stale: "auth" });
});

test("with nothing on screen yet a failure is the error screen, not an empty list", () => {
  assert.deepEqual(loadFailed({ kind: "loading" }, "auth"), { kind: "error", reason: "auth" });
});

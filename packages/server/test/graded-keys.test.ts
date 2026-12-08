import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { appendEvent, createCheck, freshSession, gradeCheck, migrate, openCheckOf, openDb } from "@lth/data";
import { shownOrder } from "@lth/domain";
import { revealGradedKeys } from "../src/teach.ts";

const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

function migrated() {
  const dir = mkdtempSync(join(tmpdir(), "lth-keys-"));
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(MIGRATIONS)) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
  const db = openDb(join(dir, "app.db"));
  migrate(db, migrations, join(dir, "app.db"));
  const { id } = freshSession(db, "проверка");
  return { db, sessionId: id };
}

/** A transcript written before the key rode along: the card must still be able
 * to say which option was right, without rewriting a single stored event. */
test("a graded verdict without a key gets the key at read time", () => {
  const { db, sessionId } = migrated();
  const check = createCheck(db, {
    sessionId,
    prompt: "Что растёт?",
    options: ["энтропия", "порядок"],
    correctIndex: 1,
    reference: "порядок не растёт",
  });
  gradeCheck(db, check.id, shownOrder(check.id, 2).indexOf(1));
  const old = appendEvent(db, {
    sessionId,
    type: "verdict",
    actor: "server",
    payload: { check_id: check.id, verdict: "correct" },
  });

  const [revealed] = revealGradedKeys(db, [old]);
  const payload = revealed?.payload as { correct?: number; verdict?: string };
  assert.equal(payload?.verdict, "correct", "прочее не тронуто");
  assert.equal(payload?.correct, shownOrder(check.id, 2).indexOf(1), "ключ в порядке показа");

  // An answer nobody graded has nothing to reveal: the key stays on the server.
  const open = createCheck(db, { sessionId, prompt: "Второй", options: ["а", "б"], correctIndex: 0, reference: "эталон" });
  const pending = appendEvent(db, { sessionId, type: "verdict", actor: "server", payload: { check_id: open.id, verdict: "correct" } });
  const [untouched] = revealGradedKeys(db, [pending]);
  assert.equal((untouched?.payload as { correct?: number }).correct, undefined, "неоценённая проверка ключа не выдаёт");
  assert.equal(openCheckOf(db, sessionId)?.id, open.id, "она и осталась открытой");
});

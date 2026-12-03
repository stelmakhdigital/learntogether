import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/api.ts";
import { failureKind, failureText } from "../src/lib/failure.ts";

const t = (key: string): string => ({ "state.offline": "офлайн", "state.error": "ошибка", "state.auth": "ключ" })[key] ?? key;

test("a failure knows which state it belongs to", () => {
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  assert.equal(failureKind(new TypeError("Failed to fetch")), "offline");
  assert.equal(failureKind(new ApiError(401, "nope")), "auth");
  assert.equal(failureKind(new ApiError(503, "down")), "error");
  assert.equal(failureKind(new ApiError(400, "bad")), "error", "отказ по форме — не состояние экрана");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  assert.equal(failureKind(new ApiError(400, "bad")), "offline", "без связи разговор про связь");
});

test("offline is not an error, and a refusal keeps its own sentence", () => {
  const online = Reflect.get(navigator, "onLine");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  assert.equal(failureText(new TypeError("Failed to fetch"), t), "офлайн", "запрос не дошёл — это офлайн");
  assert.equal(failureText(new ApiError(500, "boom"), t), "ошибка", "500 — сервер сломался, связь есть");
  assert.equal(failureText(new ApiError(401, "nope"), t), "ключ", "401 — про ключ, а не про сеть");
  assert.equal(failureText(new ApiError(400, "имя модели не может быть пустым"), t), "имя модели не может быть пустым", "отказ по форме говорит, чего не хватает");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  assert.equal(failureText(new ApiError(500, "boom"), t), "офлайн", "без связи любая жалоба — про связь");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: online }, configurable: true });
});

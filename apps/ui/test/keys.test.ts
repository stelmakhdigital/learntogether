import test from "node:test";
import assert from "node:assert/strict";
import { keyAction, sendIntent } from "../src/lib/keys.ts";

const el = (shape: {
  tagName?: string;
  isContentEditable?: boolean;
}): EventTarget => shape as unknown as EventTarget;

test("typing wins: a shortcut is not what a field receives", () => {
  assert.equal(keyAction({ key: "?", target: el({ tagName: "INPUT" }) }), null);
  assert.equal(
    keyAction({ key: "n", target: el({ tagName: "TEXTAREA" }) }),
    null,
  );
  assert.equal(
    keyAction({ key: "n", target: el({ isContentEditable: true }) }),
    null,
  );
});

test("send rides the modifier, help and new stand alone", () => {
  assert.equal(
    keyAction({
      key: "Enter",
      ctrlKey: true,
      target: el({ tagName: "TEXTAREA" }),
    }),
    "send",
  );
  assert.equal(
    keyAction({
      key: "Enter",
      metaKey: true,
      target: el({ tagName: "INPUT" }),
    }),
    "send",
  );
  assert.equal(
    keyAction({ key: "Enter", target: el({ tagName: "BODY" }) }),
    null,
  );
  assert.equal(
    keyAction({ key: "?", target: el({ tagName: "BODY" }) }),
    "help",
  );
  assert.equal(keyAction({ key: "n", target: el({ tagName: "BODY" }) }), "new");
  assert.equal(
    keyAction({ key: "n", ctrlKey: true, target: el({ tagName: "BODY" }) }),
    null,
    "ctrl+n — право браузера",
  );
});

test("the sheet rides the arrows, and typing still wins over them", () => {
  assert.equal(
    keyAction({ key: "ArrowUp", target: el({ tagName: "BODY" }) }),
    "sheetUp",
  );
  assert.equal(
    keyAction({ key: "ArrowDown", target: el({ tagName: "BODY" }) }),
    "sheetDown",
  );
  assert.equal(
    keyAction({ key: "ArrowUp", target: el({ tagName: "TEXTAREA" }) }),
    null,
    "каре́тка важнее",
  );
});

test("Esc leaves a dirty field before it closes the sheet", () => {
  const field = (value: string): EventTarget =>
    ({ tagName: "TEXTAREA", value }) as unknown as EventTarget;
  assert.equal(keyAction({ key: "Escape", target: field("черновик") }), "blur");
  assert.equal(keyAction({ key: "Escape", target: field("") }), "close");
  assert.equal(
    keyAction({ key: "Escape", target: el({ tagName: "BODY" }) }),
    "close",
  );
});

/* Ловушка аккорда: Ctrl+Enter при открытом вопросе и пустой строке. Экран
   этого хода не предлагает — значит, и клавиатура не имеет права его делать. */
test("Ctrl+Enter never drives the lesson while a question waits", () => {
  assert.equal(
    sendIntent({ words: "  ", awaiting: true, busy: false }),
    "focus",
    "рука едет к вариантам",
  );
  assert.equal(
    sendIntent({ words: "копия", awaiting: true, busy: false }),
    "say",
    "со словами — это ответ или реплика",
  );
  assert.equal(
    sendIntent({ words: "", awaiting: false, busy: false }),
    "turn",
    "вопроса нет — урок продолжается",
  );
  assert.equal(
    sendIntent({ words: "", awaiting: true, busy: true }),
    "wait",
    "ход учителя идёт — ждём",
  );
  assert.equal(
    sendIntent({ words: "текст", awaiting: false, busy: true }),
    "say",
    "слова отдаём на откуп карточке",
  );
});

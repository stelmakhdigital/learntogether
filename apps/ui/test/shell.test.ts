import test from "node:test";
import assert from "node:assert/strict";
import { shellFromHash, hashOf, openShell, closeShell, stepSheet, setSheet, reconcileHash } from "../src/lib/shell.ts";

const home = shellFromHash("");

test("an address names a surface, and an old address still means what it meant", () => {
  assert.equal(shellFromHash("#ses_ab12").surface, "lesson");
  assert.equal(shellFromHash("#ses_ab12").session, "ses_ab12");
  assert.equal(shellFromHash("#reviews").surface, "reviews");
  assert.equal(shellFromHash("#decks").surface, "decks");
  assert.equal(shellFromHash("").surface, "none");
  assert.equal(shellFromHash("").drawer, true, "голый адрес оставляет список под рукой");
  assert.equal(shellFromHash("#graph").drawer, false);
});

test("a lesson opens tall, a list opens half, and the round trip through the hash survives", () => {
  const lesson = openShell(home, "lesson", "ses_x");
  assert.equal(lesson.sheet, "full");
  assert.equal(lesson.surface, "lesson");
  assert.equal(hashOf(lesson), "ses_x");
  assert.equal(openShell(home, "reviews").sheet, "half");
  assert.equal(hashOf(openShell(home, "reviews")), "reviews");
  assert.equal(hashOf(closeShell(lesson)), "", "закрылся — карта с ящиком");
  assert.equal(hashOf({ ...closeShell(lesson), drawer: false }), "graph");
});

test("arrows move the sheet but never throw it away", () => {
  const opened = openShell(home, "lesson", "ses_x");
  assert.equal(stepSheet(opened, "up").sheet, "full", "уже на потолке");
  assert.equal(stepSheet(opened, "down").sheet, "half");
  assert.equal(stepSheet(stepSheet(opened, "down"), "down").sheet, "peek");
  assert.equal(stepSheet(stepSheet(stepSheet(opened, "down"), "down"), "down").surface, "lesson",
    "на peek лист остаётся открытым");
  assert.equal(stepSheet(opened, "down").memory.lesson, "half", "высота запоминается за поверхностью");
  assert.equal(openShell(stepSheet(opened, "down"), "lesson", "ses_x").sheet, "half",
    "вернулся — высота та, что оставил");
  assert.equal(setSheet(openShell(home, "decks"), "peek").sheet, "peek");
});

test("closing returns to the map with the drawer within reach", () => {
  const closed = closeShell(openShell(home, "decks"));
  assert.equal(closed.surface, "none");
  assert.equal(closed.session, null);
  assert.equal(closed.drawer, true);
});

test("a late hash event never snaps the sheet back to its default height", () => {
  const opened = openShell(home, "lesson", "ses_x");
  const lowered = stepSheet(opened, "down");
  // собственный клик по адресу: хэш тот же, лист уже — высота остаётся нашей
  assert.equal(reconcileHash(lowered, "#ses_x").sheet, "half");
  assert.equal(reconcileHash(lowered, "#ses_x"), lowered, "объект вообще не меняется, если место то же");
  // назад в другую поверхность — возвращается та высота, что для неё оставляли
  const round = stepSheet(openShell(home, "reviews"), "down");
  assert.equal(reconcileHash({ ...round, surface: "none", session: null }, "#reviews").sheet, "peek");
  // ящик адрес всё-таки диктует: он и есть часть адреса
  assert.equal(reconcileHash({ ...home, drawer: false }, "").drawer, true);
});

test("settings open as a sheet and are named by an address", () => {
  assert.equal(shellFromHash("#settings").surface, "settings");
  const opened = openShell(home, "settings");
  assert.equal(opened.sheet, "full", "построчные настройки на half режутся");
  assert.equal(hashOf(opened), "settings");
  assert.equal(openShell(home, "settings").drawer, true, "рейл постоянен и над листом");
});

test("chains is a place with an address", () => {
  const shell = shellFromHash("#chains");
  assert.equal(shell.surface, "chains");
  assert.equal(shell.drawer, true, "над листом drawer — развёрнутый рейл");
  assert.equal(hashOf(shell), "chains");
});

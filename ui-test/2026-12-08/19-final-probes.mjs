// 19: closing open questions — D8 (не знаю UI), D9 (carry), D11 (prompts clear same-row).
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
const shot = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const DB = new DatabaseSync("/home/arka/CODE/learntogether/data/qa-2026-12-08.db", { readOnly: true });
const log = (o) => console.log(JSON.stringify(o));
const { browser, page } = await open();

// ---------- session with a live check
const sess = await (await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "zz-qa-финал-пробы", kind: "lesson" }) })).json();
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator("button", { hasText: "Начать урок" }).first().click();
const gotCheck = await page
  .waitForFunction(() => !!document.querySelector(".check:not(.check-history) .option, .check:not(.check-history) textarea"), null, { timeout: 90_000 })
  .then(() => true)
  .catch(() => false);
log({ step: "check-appeared", gotCheck });

if (gotCheck) {
  const unk = page.locator(".check:not(.check-history) .btn-unknown").first();
  if (await unk.count()) {
    await unk.click();
    await page.waitForTimeout(14000);
    const head = await page.locator(".check:not(.check-history) .check-head").first().innerText().catch(() => null);
    const freeAns = await page.locator(".verdict-free-answer").first().innerText().catch(() => null);
    const honest = (await page.locator(".feed").innerText()).includes("Честное");
    const row = DB.prepare("select verdict, kind from check_item where session_id=? order by created_at desc limit 1").get(sess.id);
    const evt = DB.prepare("select payload from event where session_id=? and type='verdict' order by seq desc limit 1").get(sess.id);
    log({ step: "D8-unknown", head, freeAns, honestChipShown: honest, dbRow: row, dbVerdictEvt: evt ? JSON.parse(evt.payload).verdict ?? JSON.parse(evt.payload) : null });
    await page.screenshot({ path: shot("d8-unknown-ui") });
  } else {
    // free-check variant: answer flow may differ
    log({ step: "D8-unknown", note: "no .btn-unknown on this check", html: await page.locator(".check:not(.check-history)").first().innerText().catch(() => "") });
  }
}

// ---------- carry from sidechat
await page.evaluate(() => {
  const node = [...document.querySelectorAll(".feed-selectable")].find((e) => e.innerText.length > 30);
  node?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
});
await page.waitForTimeout(700);
const panelOn = await page.locator("aside.sidechat-panel").count();
if (panelOn) {
  await page.locator("aside.sidechat-panel input").first().fill("zz-qa: одним словом, о чём речь?");
  await page.keyboard.press("Enter");
  const answered = await page.waitForFunction(() => !!document.querySelector(".sidechat-answer"), null, { timeout: 30_000 }).then(() => true).catch(() => false);
  const carry = page.locator("aside.sidechat-panel button", { hasText: /перенести в урок/i }).first();
  const feedBefore = await page.locator(".feed").innerText();
  if (answered && (await carry.count())) {
    await carry.click();
    await page.waitForTimeout(2500);
    const panelAfter = await page.locator("aside.sidechat-panel").count();
    const feedAfter = await page.locator(".feed").innerText();
    const last = DB.prepare("select seq,type,actor,payload from event where session_id=? order by seq desc limit 1").get(sess.id);
    log({
      step: "D9-carry", panelAfter, feedGrew: feedAfter.length > feedBefore.length,
      lastEvt: { seq: last.seq, type: last.type, actor: last.actor, carried: JSON.parse(last.payload).carried_from ?? null },
    });
    await page.screenshot({ path: shot("d9-carry-done") });
  } else log({ step: "D9-carry", answered, carryBtn: await carry.count() });
} else log({ step: "D9-carry", note: "panel did not open" });

// ---------- prompts clear in the same row
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator('.settings-tab', { hasText: "Промпты" }).click();
await page.waitForTimeout(700);
const row0 = page.locator(".prompt-row").first();
const role0 = await row0.locator(".prompt-role").innerText();
await row0.locator("textarea").evaluate((el) => { el.value = "zz-qa-текст-переопределения"; el.dispatchEvent(new Event("input", { bubbles: true })); });
await row0.locator("button", { hasText: /сохранить/i }).click();
await page.waitForTimeout(1200);
let api = await (await fetch(API + "/v1/settings/prompts")).json();
const ovAfterSave = api.prompts.filter((p) => p.isOverride).map((p) => p.role);
const rowNow = page.locator(".prompt-row").filter({ hasText: role0 }).first();
const clearBtn = rowNow.locator("button", { hasText: /очистить/i }).first();
const hadClear = await clearBtn.count();
if (hadClear) { await clearBtn.click(); await page.waitForTimeout(1200); }
api = await (await fetch(API + "/v1/settings/prompts")).json();
const ovAfterClear = api.prompts.filter((p) => p.isOverride).map((p) => p.role);
const chips = await page.locator(".plugin-meta", { hasText: /перезапись/i }).count();
log({ step: "D11-prompts", role0, ovAfterSave, hadClear, ovAfterClear, chipsAfterClear: chips });

// ---------- cleanup + verify
await fetch(API + "/v1/sessions/" + sess.id, { method: "DELETE" });
log({ step: "cleanup", sessionsLeft: DB.prepare("select count(*) c from session where title like 'zz%'").get().c });
await browser.close();

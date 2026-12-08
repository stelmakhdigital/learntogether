// 18: integrity — UI vs API vs SQLite. Read-only.
import { open, BASE } from "./lib.mjs";
import { DatabaseSync } from "node:sqlite";
const API = BASE.replace(":4200", ":8789");
const DB = new DatabaseSync("/home/arka/CODE/learntogether/data/qa-2026-12-08.db", { readOnly: true });
const log = (o) => console.log(JSON.stringify(o));
const { browser, page } = await open();

// sessions: UI list vs API vs DB
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
const uiCards = await page.locator(".agents-pane .session-link, .drawer .session-link, aside .session-link").count().catch(()=>-1); const uiAll = await page.locator(".session-link").count();
const apiSess = await (await fetch(API + "/v1/sessions")).json();
const dbSess = DB.prepare("select count(*) c from session").get().c;
const dbWithLesson = DB.prepare("select count(*) c from session s join lesson l on l.session_id=s.id").get().c;
log({ step: "sessions", uiCards, uiAll, api: apiSess.length, dbSessions: dbSess, dbWithLesson, note: "фильтр по умолчанию 'все'?" });

// badge «ждут» vs DB checks awaiting
await page.locator('.settings-tab', { hasText: /x/ }).count().catch(() => {});
const waitingFilter = page.locator("button", { hasText: /ждут/i }).first();
if (await waitingFilter.count()) {
  await waitingFilter.evaluate((el) => el.click());
  await page.waitForTimeout(700);
  const uiWait = await page.locator(".session-link").count();
  const dbWait = DB.prepare("select count(distinct session_id) c from check_item where verdict is null").get().c;
  const apiWait = (await (await fetch(API + "/v1/sessions?waiting=1")).json()).length;
  log({ step: "waiting-badge", uiWait, apiQuery: apiWait, dbWait });
  await page.locator("button", { hasText: /все/i }).first().evaluate((el) => el.click());
}

// feed vs events for the Go-lesson
const GO = "ses_9os81uroaxj0j3yzx5ls96iz";
await page.goto(BASE + "/#" + GO, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const uiFeedRows = await page.locator(".feed > *").count();
const apiTail = await (await fetch(API + `/v1/sessions/${GO}/events?last=400`)).json();
const dbEvents = DB.prepare("select count(*) c from event where session_id=?").get(GO).c;
const dbChecks = DB.prepare("select count(*) c from check_item where session_id=?").get(GO).c;
const uiChecks = await page.locator(".check").count();
const uiGraded = await page.locator(".check.check-graded, .check.graded").count().catch(() => -1);
const dbVerdicts = DB.prepare("select count(*) c from check_item where session_id=? and verdict is not null").get(GO).c;
log({ step: "go-lesson", uiFeedRows, apiTail: apiTail.events.length, hasMore: apiTail.partial ?? apiTail.hasMore ?? null, dbEvents, uiChecks, dbChecks, uiGraded, dbVerdicts });

// reviews badge vs queue
await page.goto(BASE + "/#reviews", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
const uiDue = await page.locator(".review-card, .queue-card, .feed > *").count().catch(() => -1);
const apiCount = await (await fetch(API + "/v1/reviews/count")).json();
const dbDue = DB.prepare("select count(*) c from card where due_at <= datetime('now')").get().c;
log({ step: "reviews", uiDue, apiCount, dbDue });

// decks stats vs DB
const decks = await (await fetch(API + "/v1/decks")).json();
const dbDeckCards = DB.prepare("select d.id, d.title, count(c.id) n from deck d left join card c on c.deck_id=d.id group by d.id").all();
log({ step: "decks", api: decks.map((d) => [d.title, d.count ?? d.cards ?? null]).slice(0, 6), db: dbDeckCards.map((r) => [r.title, r.n]).slice(0, 6) });

// provider hasKey vs db
const apiProv = await (await fetch(API + "/v1/providers")).json();
const legacyKey = DB.prepare("select value from setting where key='provider'").get().value;
log({ step: "provider", apiHasKey: apiProv.presets.map((p) => [p.id, p.hasKey]), legacyRowKeyLen: JSON.parse(legacyKey).apiKey.length });

// usage line vs event payload
const usageEvt = DB.prepare("select payload from event where session_id=? and type='usage' order by seq desc limit 1").get("ses_ppr6txjcdm2fdohmd2nhfen4");
log({ step: "usage-row", usageEvt: usageEvt ? JSON.parse(usageEvt.payload) : null });

// zz-* inventory for cleanup
const zz = {
  sessions: DB.prepare("select id, title from session where title like 'zz-%' or title like 'ддд%' or title like '%zz-qa%'").all(),
  decks: DB.prepare("select id, title from deck where title like 'zz-%'").all(),
  nodes: DB.prepare("select count(*) c from node where label like 'zz-%'").get().c,
  settings: DB.prepare("select key from setting where key like 'prompt.%' or key like 'provider.key%'").all().length,
};
log({ step: "zz-inventory", ...zz });
await browser.close();

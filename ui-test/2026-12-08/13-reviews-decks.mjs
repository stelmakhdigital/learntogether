// 13: reviews queue + decks — empty response disabled, verdict from server, counter, schedule moves (DB),
// deck CRUD (empty name, direct 400, duplicates, long, <script>), import cases, stats panel, badge vs deck queue.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();

// due in DB before
const dueBefore = await (await fetch(API + "/v1/reviews/count")).json();

// --- queue
await page.goto(BASE + "/#reviews", { waitUntil: "networkidle" });
await page.waitForTimeout(1000);
out.push({ step: "queue-initial", card: await page.locator(".review-card").count(), summary: await page.locator(".reviews-summary").innerText().catch(() => null) });
await page.screenshot({ path: shotPath("reviews-queue") });
// empty answer -> disabled
const sendBtn = page.locator(".review-card .check-actions .btn-primary, .reviews .check-actions .btn-primary").first();
out.push({ step: "empty-answer-disabled", disabled: await sendBtn.isDisabled().catch(() => "n/a") });
// reason + cue + node title
out.push({ step: "queue-card", html: await page.locator(".review-card").first().innerText().catch(() => null) });
// answer first card (free text), confidence
if (await page.locator(".review-card").count()) {
  const nodeTitle = await page.locator(".review-node").innerText().catch(() => null);
  // find node due in DB before/after via API node search by title
  const node = await (await fetch(API + "/v1/search?q=" + encodeURIComponent(nodeTitle.slice(0, 20)))).json().then((r) => r.results[0]);
  const nodeBefore = node ? await (await fetch(API + "/v1/nodes/" + node.id)).json() : null;
  const inp = page.locator(".review-card textarea, .review-card input[type=text]").first();
  await inp.fill("zz-qa-ответ повторения");
  const rng = page.locator(".confidence-slider input, input.confidence-slider").first();
  if (await rng.count()) await rng.fill("60");
  await sendBtn.click();
  await page.waitForTimeout(2000);
  out.push({ step: "answered", verdictChip: await page.locator(".verdict-chip").innerText().catch(() => null), next: await page.locator("button", { hasText: /следующ/i }).count() });
  await page.screenshot({ path: shotPath("reviews-verdict") });
  if (await page.locator("button", { hasText: /следующ/i }).count()) await page.locator("button", { hasText: /следующ/i }).click();
  await page.waitForTimeout(1200);
  const nodeAfter = node ? await (await fetch(API + "/v1/nodes/" + node.id)).json() : null;
  out.push({ step: "schedule-moved", before: nodeBefore?.due_at ?? nodeBefore, after: nodeAfter?.due_at ?? nodeAfter });
  await page.locator(".drawer-nav button").filter({ hasText: "Повторения" }).first().click().catch(() => {});
  // badge vs queue left
  await page.waitForTimeout(500);
  out.push({ step: "badge-after", badge: await page.locator(".drawer-nav .tab-badge, .drawer-nav [class*=badge]").first().innerText().catch(() => null), dueApi: (await (await fetch(API + "/v1/reviews/count")).json()).due });
}
// deck-scoped queue: open from deck «К повторению»
await page.goto(BASE + "/#decks", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.screenshot({ path: shotPath("decks-list") });
out.push({ step: "decks", rows: await page.locator(".deck-table tbody tr").count(), toReviewDisabled: await page.locator(".deck-table button", { hasText: /к повторению|повторени/i }).first().isDisabled().catch(() => "n/a") });

// create deck: empty name disabled
const nameInp = page.locator(".deck-create input").first();
const createBtn = page.locator(".deck-create button").first();
out.push({ step: "deck-create-empty", disabled: await createBtn.isDisabled().catch(() => "n/a") });
await nameInp.fill("zz-qa-колода");
await createBtn.click();
await page.waitForTimeout(900);
// duplicate
await nameInp.fill("zz-qa-колода");
await createBtn.click();
await page.waitForTimeout(900);
out.push({ step: "deck-dup", err: await page.locator(".state-error").first().innerText().catch(() => null), rows: await page.locator(".deck-table tbody tr").count() });
// long + injection
await nameInp.fill("zz-qa-" + "и".repeat(120));
await createBtn.click();
await page.waitForTimeout(700);
await nameInp.fill("zz-qa-<script>alert(1)</script>");
await createBtn.click();
await page.waitForTimeout(700);
let alerted = false;
page.on("dialog", async (d) => { alerted = true; await d.dismiss(); });
const decksApi = await (await fetch(API + "/v1/decks")).json();
out.push({ step: "decks-created", decks: decksApi.decks.map((d) => d.title.slice(0, 24) + `(${d.title.length})`), alerted });
// direct POST empty
const r400 = await fetch(API + "/v1/decks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "  " }) });
out.push({ step: "deck-400", status: r400.status, body: await r400.text() });

// import into zz-qa-колода: file with valid pairs + trash + too big
const myDeck = decksApi.decks.find((d) => d.title === "zz-qa-колода");
writeFileSync("/tmp/zz-qa-cards.txt", "что такое s || len(s)\t3 и 5\nмусорная строка без табуляции\nчто такое cap(s)\tемкость базового массива\n");
await page.locator(".deck-table tbody tr").filter({ hasText: "zz-qa-колода" }).locator("button", { hasText: /импорт/i }).click();
await page.locator('input[type=file]').last().setInputFiles("/tmp/zz-qa-cards.txt");
await page.waitForTimeout(2000);
out.push({ step: "import-mixed", note: await page.locator(".decks").innerText().then((t) => (t.match(/создано[^\n]*/i) || [null])[0]).catch(() => null), req: net.slice(-2).map((n) => `${n.method} ${decodeURIComponent(n.path)} → ${n.status}`) });
await page.screenshot({ path: shotPath("decks-import") });

// stats panel of a seeded deck with cards: click default deck stats
await page.locator(".deck-table tbody tr").first().locator("button").first().click().catch(() => {});
await page.waitForTimeout(900);
out.push({ step: "deck-stats", img: await page.locator('[role="img"]').count(), statsText: await page.locator(".decks").innerText().then((t) => t.slice(0, 600)).catch(() => null) });
await page.screenshot({ path: shotPath("decks-stats") });

// cleanup decks
for (const d of decksApi.decks.filter((x) => x.title.startsWith("zz-qa-"))) {
  await fetch(API + "/v1/decks/" + d.id, { method: "DELETE" }).catch(() => {});
}
out.push({ step: "cleanup", ok: true });
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
unlinkSync("/tmp/zz-qa-cards.txt");

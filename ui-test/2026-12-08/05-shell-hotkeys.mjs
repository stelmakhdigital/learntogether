// 05: hotkeys + shortcuts overlay + RU layout + focus return detail.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

// focus return with the real opener «+ Урок»
await page.getByRole("button", { name: "+ Урок" }).click();
await page.waitForTimeout(500);
const openedFocus = await page.evaluate(() => document.activeElement?.className);
await page.evaluate(() => document.querySelector(".sheet").focus());
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
out.push({
  step: "focus-return-plus-urok",
  focusWhileOpen: openedFocus,
  afterClose: await page.evaluate(() => ({ cls: document.activeElement?.className, text: document.activeElement?.textContent?.trim().slice(0, 20) })),
});

// back on root: 'n' opens new lesson with focus in the field
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.keyboard.press("n");
await page.waitForTimeout(500);
out.push({
  step: "key-n",
  hash: await page.evaluate(() => location.hash),
  focus: await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: document.activeElement?.className })),
});
await page.screenshot({ path: shotPath("hotkey-n") });

// '?' opens overlay
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await page.keyboard.press("?");
await page.waitForTimeout(400);
const ov = await page.evaluate(() => {
  const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => x.getAttribute("aria-modal") === "true") || null;
  return d ? { name: d.getAttribute("aria-label"), modal: d.getAttribute("aria-modal"), rows: [...d.querySelectorAll("tr,kbd,.keys-row")].length, text: d.innerText.slice(0, 500) } : null;
});
out.push({ step: "overlay-open", ov });
await page.screenshot({ path: shotPath("shortcuts-overlay") });
if (ov) {
  // Tab trap
  let inside = true;
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    inside = await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]'));
    if (!inside) break;
  }
  out.push({ step: "overlay-tab-trap", staysInside: inside });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const closed = await page.evaluate(() => !document.querySelector('[aria-modal="true"]'));
  // backdrop click
  await page.keyboard.press("?");
  await page.waitForTimeout(300);
  await page.mouse.click(20, 20);
  await page.waitForTimeout(300);
  const closedByBackdrop = await page.evaluate(() => !document.querySelector('[aria-modal="true"]'));
  out.push({ step: "overlay-close", closedByEsc: closed, closedByBackdrop });
}

// typing 'n' inside a field must not trigger anything
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.locator('input[aria-label]').last().click();
await page.keyboard.type("n?n");
out.push({
  step: "typing-ignores-hotkeys",
  value: await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value).filter(Boolean).join("|")),
  overlay: await page.evaluate(() => !!document.querySelector('[aria-modal="true"]')),
  hash: await page.evaluate(() => location.hash),
});

// RU layout: physical KeyN with key 'т' must NOT fire (e.key based) — verify behavior
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
const ruFire = await page.evaluate(() => {
  const ev = new KeyboardEvent("keydown", { key: "т", code: "KeyN", bubbles: true });
  window.dispatchEvent(ev);
  return new Promise((r) => setTimeout(() => r(location.hash), 400));
});
out.push({ step: "ru-layout-n", hashAfterKeyТ: ruFire || "(no hash = not fired)" });

// Ctrl+Enter inside the new-lesson textarea = create (send action)
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
const ta = page.locator(".sheet textarea").first();
await ta.fill("zz-qa-хоткей");
await page.keyboard.press("Control+Enter");
await page.waitForTimeout(1200);
const sess = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/sessions")).json();
const created = sess.filter((s) => s.title === "zz-qa-хоткей");
out.push({ step: "ctrl-enter-creates", count: created.length, id: created[0]?.id });
// cleanup
for (const s of created) await fetch(BASE.replace(":4200", ":8789") + "/v1/sessions/" + s.id, { method: "DELETE" });

console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();

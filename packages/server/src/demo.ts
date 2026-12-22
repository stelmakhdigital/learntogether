import type { Transport } from "@lth/models";

/** Демо-строитель, как в learnharness: отдельная роль пишет однофайловый
 * HTML, headless-браузер проверяет его до показа ученику. Непроверенное
 * не отдаётся: три попытки с фидбеком об ошибках — и job честно падает. */

export const DEMO_MAX_ATTEMPTS = 3;
export const DEMO_MAX_HTML = 200_000;

export type DemoPayload = { title: string; brief: string };

export function parseDemoPayload(raw: string): DemoPayload {
  const parsed = JSON.parse(raw) as { title?: unknown; brief?: unknown };
  if (typeof parsed.title !== "string" || parsed.title.trim() === "") throw new Error("демо-job: нет заголовка");
  if (typeof parsed.brief !== "string" || parsed.brief.trim() === "") throw new Error("демо-job: нет брифа");
  return { title: parsed.title.trim(), brief: parsed.brief.trim() };
}

export function demoBuilderPrompt(brief: string, previousErrors: string[]): string {
  const retry =
    previousErrors.length === 0
      ? ""
      : `\n\nПредыдущая попытка не прошла headless-проверку. Исправь ошибки и верни весь HTML заново:\n${previousErrors.map((e) => `- ${e}`).join("\n")}`;
  return (
    "Ты строитель интерактивных демо для урока. Напиши ОДИН самодостаточный HTML-документ " +
    "(vanilla JS + Canvas/SVG, без внешних запросов, CDN и fetch). Регуляторы и визуальная модель " +
    "должны наглядно показывать понятие из брифа. Ответь строго JSON без пояснений: " +
    '{"title":"короткий заголовок","html":"полный HTML-документ"}.' +
    retry +
    `\n\nБриф:\n${brief}`
  );
}

export function parseDemoReply(text: string): { title: string; html: string } {
  const cleaned = text.replace(/^\s*```[a-z]*\s*/i, "").replace(/\s*```\s*$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("строитель демо не вернул JSON");
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { title?: unknown; html?: unknown };
  if (typeof parsed.html !== "string" || parsed.html.trim() === "") throw new Error("строитель демо вернул пустой HTML");
  if (parsed.html.length > DEMO_MAX_HTML) throw new Error("HTML демо слишком большой");
  const title = typeof parsed.title === "string" && parsed.title.trim() !== "" ? parsed.title.trim() : "Демо";
  return { title, html: parsed.html };
}

/** Headless-проверка: страница грузится, ошибок консоли и pageerror нет,
 * тело не пустое. Возвращает список ошибок (пустой — демо чистое). */
export async function verifyDemoHtml(
  html: string,
  launch: () => Promise<{
    newPage: () => Promise<{
      setContent: (html: string, opts?: { waitUntil?: string }) => Promise<void>;
      on: (event: "pageerror" | "console", fn: (arg: unknown) => void) => void;
      waitForTimeout: (ms: number) => Promise<void>;
      close: () => Promise<void>;
    }>;
    close: () => Promise<void>;
  }>,
): Promise<string[]> {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: unknown) => errors.push(`pageerror: ${error instanceof Error ? error.message : String(error)}`));
    page.on("console", (message: unknown) => {
      const type = (message as { type?: () => string }).type?.();
      if (type === "error") errors.push(`console: ${(message as { text?: () => string }).text?.() ?? ""}`);
    });
    await page.setContent(html, { waitUntil: "load" });
    await page.waitForTimeout(500);
    await page.close();
    return errors;
  } finally {
    await browser.close();
  }
}

async function launchChromium(): Promise<Awaited<ReturnType<Parameters<typeof verifyDemoHtml>[1]>>> {
  const { chromium } = await import("playwright");
  return chromium.launch() as unknown as Awaited<ReturnType<Parameters<typeof verifyDemoHtml>[1]>>;
}

/** Строит и проверяет демо: до DEMO_MAX_ATTEMPTS попыток с фидбеком. */
export async function buildDemo(
  transport: Transport,
  payload: DemoPayload,
  verify: (html: string) => Promise<string[]> = (html) => verifyDemoHtml(html, launchChromium),
): Promise<{ title: string; html: string }> {
  const errors: string[] = [];
  let lastProblem = "неизвестная ошибка";
  for (let attempt = 1; attempt <= DEMO_MAX_ATTEMPTS; attempt += 1) {
    const reply = await transport.chat({
      messages: [
        { role: "system", content: demoBuilderPrompt(payload.brief, errors) },
        { role: "user", content: "Собери демо по брифу." },
      ],
      tools: [],
    });
    let candidate: { title: string; html: string };
    try {
      candidate = parseDemoReply(reply.text);
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : String(error);
      errors.push(lastProblem);
      continue;
    }
    const found = await verify(candidate.html);
    if (found.length === 0) return candidate;
    lastProblem = found.join("; ");
    errors.push(...found);
  }
  throw new Error(`демо не прошло проверку за ${DEMO_MAX_ATTEMPTS} попытки: ${lastProblem}`);
}

import test from "node:test";
import assert from "node:assert/strict";
import {
  CATCH_UP_MS,
  NOTE_LABELS,
  noteLabel,
  reviewIntervalDays,
  reviewSkipReason,
  COUNTER_TAIL,
  FEED_MAX,
  FEED_PAGE,
  FEED_PREVIEW_MAX,
  FEED_QUOTE_MAX,
  LONG_SPEECH,
  clip,
  foldsSpeech,
  idParts,
  openCheckId,
  payloadText,
  pollDue,
  showCounter,
  stripEmphasis,
  verdictQuote,
  visibleEvents,
  windowOf,
} from "../src/feed.ts";
import { previewText } from "../src/markdown.ts";
import { translate, type Language } from "../src/i18n.ts";

// clip режет графемы — и предел меряем той же единицей, не кодовыми точками.
const graphemeCount = (text: string): number => [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(text)].length;

function rows(count: number): { seq: number }[] {
  return Array.from({ length: count }, (_, index) => ({ seq: index + 1 }));
}

test("the feed renders at most 100 records at a time, and 500 arrive in one server page", () => {
  assert.equal(FEED_PAGE, 100, "окно ленты закреплено числом, а не обещанием");
  assert.equal(FEED_MAX, 500, "одна страница равна пределу серверного /events");

  const long = rows(520);
  const first = visibleEvents(long, 1);
  assert.equal(first.items.length, 100);
  assert.equal(first.hidden, 420);
  assert.equal(first.items[0]?.seq, 421, "показываем свежий конец ленты, а не её начало");

  assert.equal(visibleEvents(long, 2).items.length, 200);
  assert.equal(visibleEvents(long, 5).items.length, 500);
  assert.equal(visibleEvents(long, 6).items.length, 520, "просили всё — получили всё");
});

test("a short feed renders whole and hides nothing", () => {
  const short = rows(3);
  const view = visibleEvents(short, 1);
  assert.equal(view.items.length, 3);
  assert.equal(view.hidden, 0);
  assert.deepEqual(windowOf(3, 1), { start: 0, shown: 3 });
  assert.deepEqual(windowOf(0, 1), { start: 0, shown: 0 });
});

test("the open check is the one asked about and not yet decided", () => {
  const open = { type: "check_opened", payload: { check_id: "chk_1" } };
  const said = { type: "answer", payload: { check_id: "chk_1" } };
  const verdict = { type: "verdict", payload: { check_id: "chk_1" } };
  const next = { type: "check_opened", payload: { check_id: "chk_2" } };

  assert.equal(openCheckId([]), null);
  assert.equal(openCheckId([open]), "chk_1");
  assert.equal(openCheckId([open, said]), "chk_1", "отвечено, вердикта нет — проверка ещё открыта");
  assert.equal(openCheckId([open, said, verdict]), null);
  assert.equal(openCheckId([open, said, verdict, next]), "chk_2");
  assert.equal(openCheckId([{ type: "say", payload: "не объект" }]), null, "сломанный payload не роняет ленту");
});

test("the composer counts only near the limit, and long speech folds", () => {
  assert.equal(COUNTER_TAIL, 200);
  assert.equal(LONG_SPEECH, 1200);
  assert.equal(showCounter(0, 4000), false);
  assert.equal(showCounter(3799, 4000), false, "предел показываем, когда осталось 200 знаков");
  assert.equal(showCounter(3800, 4000), true);
  assert.equal(foldsSpeech(1200), false);
  assert.equal(foldsSpeech(1201), true);
});

// Правило «лента = транскрипт»: экран урока догоняет сервер сам (другое окно
// или скрипт двигают урок). Числа закреплены, а не обещаны.
test("the open lesson catches up with the server on a quiet poll, never under foot", () => {
  assert.equal(CATCH_UP_MS, 4000, "интервал догона закреплён числом");
  assert.ok(CATCH_UP_MS >= 1000, "не молотить сервер чаще раза в секунду");
  assert.ok(CATCH_UP_MS <= 15_000, "окно не должно врать о уроке дольше пятнадцати секунд");
  assert.equal(pollDue({ speaking: false, sending: false, hidden: false }), true);
  assert.equal(pollDue({ speaking: true, sending: false, hidden: false }), false, "пока ход идёт, лента догонит сама на финализации");
  assert.equal(pollDue({ speaking: false, sending: true, hidden: false }), false, "среди отправки say не подменять ленту");
  assert.equal(pollDue({ speaking: false, sending: false, hidden: true }), false, "скрытая вкладка не смотрит");
});

test("payload text survives nonsense instead of throwing", () => {
  assert.equal(payloadText({ payload: { text: "сказано" } }), "сказано");
  assert.equal(payloadText({ payload: null }), "");
  assert.equal(payloadText({ payload: { text: 7 } }), "");
});

test("teacher markdown stars are stripped for the plain feed, a lone star survives", () => {
  assert.equal(stripEmphasis("главное — **практика**, а не звёздочка *"), "главное — практика, а не звёздочка *");
  assert.equal(stripEmphasis("без разметки"), "без разметки");
});

// Закреплённый repro из scripts/acceptance/folds-repro.mts (ветка acceptance/stage2-probe,
// данные — живая строка прогона stop-event.png на 364f52d): свёрнутая длинная
// реплика показывала литеральные ** в предпросмотре.
test("the fold preview of a long speech carries words only — no literal **", () => {
  const speech =
    "Ты впервые за урок задал вопрос, а не повторил фразу. Это сдвиг, и я на него отвечаю. **Кипятильник.** " +
    "Тэны нагревают воду, вода остывает — и её тепло уходит в комнату, но никогда не собирается назад само. ".repeat(14);
  assert.ok(foldsSpeech(speech.length), "эталонная строка должна сворачиваться");
  const summary = clip(stripEmphasis(previewText(speech)), FEED_PREVIEW_MAX);
  assert.ok(!summary.includes("**"), `в предпросмотре разметка: ${summary.slice(0, 80)}`);
  // clip режет графемы — и предел мерим графемами, а не кодовыми точками.
  assert.ok(Array.from(summary).length <= FEED_PREVIEW_MAX + 1, "многоточие — единственный знак поверх предела (clip считает графемы)");

  // Незакрытая разметка (ход, обрезанный на потоке) — тот же класс симптома.
  const unclosed = clip(stripEmphasis(previewText("**хвост без конца")), FEED_PREVIEW_MAX);
  assert.ok(!unclosed.includes("**"), `незакрытая разметка протекла: ${unclosed}`);
});

test("a quoted server line is clamped, the cut is visible as an ellipsis", () => {
  assert.equal(clip("короткая причина", 120), "короткая причина");
  const long = "р".repeat(200);
  assert.equal(clip(long, 120), "р".repeat(120) + "…");
});

// Sentry: clip резал по UTF-16 и рвал эмодзи за BMP — сиротский суррогат
// попадал в текст экрана (U+FFFD в aria-label). Границы — ровно 120 и 160.
test("clip cuts by characters, not by UTF-16 units: no orphan surrogate on the cut", () => {
  for (const max of [120, 160]) {
    const astral = "🔥"; // два юнита UTF-16, один знак
    const text = "а".repeat(max - 1) + astral + "хвост";
    const cut = clip(text, max);
    assert.ok(!cut.includes("\uFFFD"), `max=${max}: в обрезке битый символ`);
    assert.ok(!/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF])/.test(cut), `max=${max}: сиротский суррогат`);
    assert.ok(cut.endsWith("…"));
    assert.equal(cut, "а".repeat(max - 1) + astral + "…", "эмодзи на границе остаётся целым");
  }
});

test("clip keeps ZWJ families whole: the cut falls between graphemes, not code points", () => {
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
  assert.ok([...family].length >= 7, "подстраховка: семья из нескольких кодовых точек");
  const cut = clip("а".repeat(10) + family + "хвост", 11);
  assert.equal(cut, "а".repeat(10) + family + "…", "семья на границе остаётся целой");
});

test("a verdict speaks the dictionary; the grader's words come clamped, whole in the title", () => {
  assert.deepEqual(verdictQuote({ status: "passed", reason: "matched", reason_code: "matched" }), { passed: true, kind: "none" });
  assert.deepEqual(verdictQuote({ status: "not_yet", reason: "", reason_code: "no_answer" }), {
    passed: false,
    kind: "key",
    key: "card.reason.no_answer",
  });

  // judge_note — дословные слова оценщика: на экран не больше FEED_QUOTE_MAX знаков.
  const note = "н".repeat(300);
  const raw = verdictQuote({ status: "not_yet", reason: note, reason_code: "judge_note", reason_data: { text: note } });
  assert.equal(raw.kind, "raw");
  assert.equal(raw.passed, false, "факт верно/не-так едет рядом со словами — строка берёт его отсюда");
  if (raw.kind === "raw") {
    // clip режет графемы (Intl.Segmenter) — и предел мерим графемами.
    assert.equal(graphemeCount(raw.text), FEED_QUOTE_MAX + 1, "обрезок плюс многоточие, в графемах — той же меркой, что режет clip");
    assert.equal(raw.full, note, "целиком — в подсказке");
    assert.equal(raw.code, "judge_note");
  }

  // Код, которого экран ещё не знает, — тоже цитата, а не выдуманная строка.
  const future = verdictQuote({ status: "not_yet", reason: "новое слово сервера", reason_code: "quantum_reason" });
  assert.equal(future.kind, "raw");

  // Пустой отказ — молчание, а не голый статус с точкой.
  assert.deepEqual(verdictQuote({ status: "not_yet" }), { passed: false, kind: "none" });
  assert.deepEqual(verdictQuote({ status: "not_yet", reason_code: "judge_note", reason_data: { text: "" } }), { passed: false, kind: "none" });
});

test("ids fold to seven characters plus ellipsis; the whole one waits in the title", () => {
  const line = "Открытая проверка chk_bb8f9858-0032-43d0-83c8-b3841e392f6f (choice)";
  const parts = idParts(line);
  assert.equal(parts[0], "Открытая проверка ");
  assert.deepEqual(parts[1], { full: "chk_bb8f9858-0032-43d0-83c8-b3841e392f6f", short: "chk_bb8…" });
  assert.equal(parts[2], " (choice)");
  assert.deepEqual(idParts("текст без идентификаторов"), ["текст без идентификаторов"]);
});

// Типы событий сервера собираются из исходников, а не переписываются руками:
// ручной список 2026-11-30 (1e1722f) сам стал дрейфующей копией — новый тип
// доезжал сюда только вместе с правкой теста. Скан берёт литералы `type: "..."`
// из той же пары директорий, что и живой grep ревьюера, и вычитает слова
// JSON-схемы инструментов (это типы параметров, а не событий). UI не видит
// @lth/data — поэтому скан по файлам, а не импорт списка из репозитория.
const SCHEMA_TYPE_WORDS = new Set(["array", "boolean", "integer", "number", "object", "string"]);

async function serverEventTypes(): Promise<string[]> {
  const { readdir, readFile } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const found = new Set<string>();
  for (const dir of ["../../../packages/data/src", "../../../packages/server/src"]) {
    const walk = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const full = `${path}/${entry.name}`;
        if (entry.isDirectory()) await walk(full);
        else if (/\.m?tsx?$/.test(entry.name)) {
          const source = await readFile(full, "utf8");
          for (const match of source.matchAll(/type:\s*"([a-z_]+)"/g)) {
            if (!SCHEMA_TYPE_WORDS.has(match[1]!)) found.add(match[1]!);
          }
        }
      }
    };
    await walk(fileURLToPath(new URL(dir, import.meta.url)));
  }
  return [...found].sort();
}

test("every event type the server writes has a name in the feed, never a raw code", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const types = await serverEventTypes();
  // Подстраховка скана: сломанный путь не должен причесать список до нуля.
  assert.ok(types.includes("verdict") && types.length >= 15, `серверных событий собрано подозрительно мало: ${types.join(",")}`);

  // Свою ветку рендера (реплика, карточка, вердикт) компонент объявляет сравнением
  // event.type — читаем её из исходника, чтобы тест не держал второй список про себя.
  const component = readFileSync(fileURLToPath(new URL("../src/Lesson.tsx", import.meta.url)), "utf8");
  for (const type of types) {
    const ownLine = component.includes(`event.type === "${type}"`);
    assert.ok(
      NOTE_LABELS[type] !== undefined || ownLine,
      `лента напечатает «${type}» сырым кодом: нет ни метки в NOTE_LABELS, ни своей ветки в Lesson.tsx`,
    );
    if (NOTE_LABELS[type] !== undefined) {
      for (const language of ["ru", "en"] as const) {
        assert.notEqual(translate(language, NOTE_LABELS[type]), NOTE_LABELS[type], `${type}: метки нет в ${language}`);
      }
    }
  }

  // Кейс review_skipped живёт за текстом узла: метка есть, payload читается.
  const skipped = {
    type: "review_skipped",
    payload: { claim_id: "clm_1", text: "энтропия — логарифм", reason: "unparsable_due_at" },
  };
  assert.ok(types.includes("review_skipped"), "review_skipped не доехал из серверных исходников");
  assert.equal(payloadText(skipped), "энтропия — логарифм", "review_skipped: текст узла не читается из payload");
});

test("the review line names the term the scheduler chose, and admits when it cannot", () => {
  const say = (event: { type: string; payload: unknown }, language: Language = "ru"): string =>
    noteLabel(event, (key, params) => translate(language, key, params));

  const reviewed = { type: "review", payload: { claim_id: "clm_1", text: "энтропия — логарифм", interval_days: 3.2 } };
  assert.equal(reviewIntervalDays(reviewed), 3, "срок округляется до дня — ленты с 3.2 дн. не бывает");
  assert.equal(say(reviewed), "повтор через 3 дн.");
  assert.equal(say(reviewed, "en"), "review due in 3 d");
  assert.equal(say({ type: "review", payload: { claim_id: "clm_1" } }), "повтор назначен, срок не назван");
  assert.equal(say({ type: "review", payload: { interval_days: "завтра" } }), "повтор назначен, срок не назван");
  assert.equal(say({ type: "review", payload: { interval_days: -1 } }), "повтор назначен, срок не назван");
  assert.equal(reviewIntervalDays({ type: "review", payload: { interval_days: Number.NaN } }), null);

  // Неизвестный тип остаётся кодом: выдуманная лента сказала бы то, чего сервер не писал.
  assert.equal(say({ type: "quantum_leap", payload: {} }), "quantum_leap");
  // Остальные заметки метятся как раньше — параметр нужен только повтору.
  assert.equal(say({ type: "claim", payload: { text: "узел" } }), "узел знания");

  // review_skipped: вердикт записан, срок не тронут — строка говорит и то, и то.
  // Текст узла (payload.text) дописывает ветка заметок, здесь — сама метка.
  assert.equal(
    say({ type: "review_skipped", payload: { claim_id: "clm_1", text: "энтропия", reason: "unparsable_due_at" } }),
    "срок не передвинут (причина: unparsable_due_at)",
  );
  assert.equal(
    say(
      { type: "review_skipped", payload: { claim_id: "clm_1", text: "энтропия", reason: "unparsable_due_at" } },
      "en",
    ),
    "due date not moved (reason: unparsable_due_at)",
  );
  // Нечитаемый reason (нет, не строка, одни пробелы) — честная строка без выдуманной причины.
  for (const payload of [{}, { reason: "" }, { reason: "   " }, { reason: 7 }, { reason: null }]) {
    assert.equal(say({ type: "review_skipped", payload }), "срок не передвинут, причина не записана", JSON.stringify(payload));
    assert.equal(
      say({ type: "review_skipped", payload }, "en"),
      "due date not moved, no reason recorded",
      JSON.stringify(payload),
    );
  }
  // Чужой текст сервера не декор: код причины зажат, как любая цитата ленты.
  const longReason = "r".repeat(FEED_QUOTE_MAX + 40);
  assert.equal(
    reviewSkipReason({ type: "review_skipped", payload: { reason: longReason } }),
    `${"r".repeat(FEED_QUOTE_MAX)}…`,
    "длинный reason не зажат до предела цитаты",
  );
});

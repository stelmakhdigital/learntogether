export const LANGUAGES = ["ru", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Russian is the source of truth: every key must exist here first. */
const ru = {
  "app.name": "Учимся вместе",
  "app.tagline": "учитель, который проверяет, а не пересказывает",
  "lang.switch": "English",
  "lessons.title": "Уроки",
  "lessons.new": "Новый урок",
  "lessons.new.placeholder": "Осваиваю тему",
  "lessons.loading": "Читаю список…",
  "lessons.empty": "Уроков пока нет. Начни с темы, в которую хочешь разобраться.",
  "lessons.error": "Список уроков не пришёл",
  "lessons.retry": "Повторить",
  "lessons.count": "Уроков: {count}",
  "model.notconfig": "Модель не настроена: задай LLM_BASE_URL и LLM_MODEL",
  "model.line": "{model} на {endpoint}",
  "model.key": "ключ задан",
  "model.nokey": "ключ не нужен",
  "server.offline": "Сервер не отвечает: приложение запущено? Адрес {endpoint}",
  "server.notoken": "Нет токена доступа: приложение открыто не через сервер",
  "common.retry": "Повторить",
  "lesson.back": "К списку уроков",
  "lesson.turnline": "Ход урока",
  "lesson.turnline.loading": "Читаю ход урока…",
  "lesson.turnline.error": "Факты урока не пришли",
  "turnline.plan.label": "план:",
  "turnline.plan.unit": "узел(ов)",
  "turnline.held.label": "удержано",
  "turnline.wait.check": "ждёт ответа на проверку",
  "turnline.wait.step": "ждёт шага",
  "turnline.wait.probing": "снимаем замер",
  "turnline.wait.planned": "ждёт открытого шага",
  "turnline.wait.teaching": "держим шаг",
  "turnline.wait.closing": "собираем самообъяснение",
  "turnline.wait.done": "урок закрыт",
  "turnline.details": "данные хода — для сверки",
  "turnline.source": "источник: journal.facts — «{line}»",
  "lesson.side": "План и удержанное",
  "lesson.side.soon": "План и удержанное придут вместе с карточкой проверки.",
  "feed.title": "Лента урока",
  "feed.loading": "Читаю ленту…",
  "feed.stale": "Лента не обновилась — показан последний вид",
  "feed.empty": "Пока тихо. Скажите учителю первое слово.",
  "feed.more": "Показать ещё {count}",
  "feed.teacher": "Учитель",
  "feed.learner": "Ты",
  "feed.server": "Сервер",
  "feed.answer.unknown": "сказал, что не знает",
  "feed.answer.choice": "выбрал вариант {n}",
  "feed.answer.confidence": "уверенность {value}",
  "feed.verdict.passed": "верно",
  "feed.verdict.notyet": "пока не так",
  "card.caption.choice": "проверка · выбор",
  "card.caption.explain": "проверка · свободный ответ",
  "card.open": "открыта",
  "card.closed": "закрыта",
  "card.confidence": "уверенность",
  "card.reasoning": "как я рассуждал",
  "card.answer": "Ответить",
  "card.dontknow": "Не знаю",
  "card.pending": "отправлено, ждёт вердикта…",
  "card.your-answer": "твой ответ: {answer} · уверенность {confidence}",
  "card.answer.unknown": "не знаю",
  "card.passed": "верно",
  "card.notyet": "пока не так",
  "card.reason.mismatched": "Твой вариант не подошёл. Вернись к разговору — учитель задаст новый вопрос.",
  "card.reason.unknown": "Честно: «не знаю» записано. Вернёмся к вопросу позже.",
  "card.reason.no_answer": "Ответ не дошёл: выбери вариант или напиши слово.",
  "card.reason.reference-item": "Не хватает пункта эталона — скажи его своими словами.",
  "card.reason.title": "код сервера: {code}",
  "card.judge.wait": "оценщик не ответил; твой ответ сохранён, вопрос остался открытым",
  "card.grade-again": "Попросить оценить снова",
  "card.hint": "↑↓ — переход · Enter — выбрать · Esc — снять выбор",
  "feed.note.claim": "узел знания",
  "feed.note.plan_node": "узел плана",
  "feed.note.goal": "цель урока",
  "feed.note.phase": "смена фазы",
  "feed.note.step_opened": "шаг открыт",
  "feed.note.step_accepted": "шаг принят",
  "feed.note.limit_hit": "предел хода",
  "feed.note.contradiction": "противоречие",
  "feed.note.turn_stopped": "ход остановлен",
  "turn.speaking": "учитель говорит…",
  "turn.stop": "стоп",
  "turn.retry": "повторить ход",
  "composer.label": "Сказать учителю",
  "composer.placeholder": "сказать учителю…",
  "composer.say": "Сказать",
  "composer.notanswer": "Это не ответ на проверку — ответ даётся в карточке.",
  "focus.hint": "Переключение фокуса видно: Tab, Shift+Tab",
} as const;

export type Key = keyof typeof ru;

/** Every key the interface may ask for; tests walk this list. */
export const KEYS = Object.keys(ru) as Key[];

const en: Record<Key, string> = {
  "app.name": "Learn together",
  "app.tagline": "a teacher that checks, not retells",
  "lang.switch": "Русский",
  "lessons.title": "Lessons",
  "lessons.new": "New lesson",
  "lessons.new.placeholder": "Topic I am learning",
  "lessons.loading": "Reading the list…",
  "lessons.empty": "No lessons yet. Start with a topic you want to understand.",
  "lessons.error": "The lesson list did not arrive",
  "lessons.retry": "Retry",
  "lessons.count": "Lessons: {count}",
  "model.notconfig": "No model configured: set LLM_BASE_URL and LLM_MODEL",
  "model.line": "{model} at {endpoint}",
  "model.key": "key set",
  "model.nokey": "no key needed",
  "server.offline": "Server is not answering. Is it running? Address {endpoint}",
  "server.notoken": "Missing access token: this page was not opened through the server",
  "common.retry": "Retry",
  "lesson.back": "Back to lessons",
  "lesson.turnline": "Lesson state",
  "lesson.turnline.loading": "Reading the lesson state…",
  "lesson.turnline.error": "The lesson facts did not arrive",
  "turnline.plan.label": "plan:",
  "turnline.plan.unit": "node(s)",
  "turnline.held.label": "held",
  "turnline.wait.check": "awaiting an answer to the check",
  "turnline.wait.step": "awaiting a step",
  "turnline.wait.probing": "measuring what holds",
  "turnline.wait.planned": "awaiting an open step",
  "turnline.wait.teaching": "holding the step",
  "turnline.wait.closing": "gathering the self-explanation",
  "turnline.wait.done": "lesson done",
  "turnline.details": "turn data — for comparison",
  "turnline.source": "source: journal.facts — \"{line}\"",
  "lesson.side": "Plan and what you hold",
  "lesson.side.soon": "The plan and held notes arrive with the check card.",
  "feed.title": "Lesson feed",
  "feed.loading": "Reading the feed…",
  "feed.stale": "The feed did not refresh — showing the last view",
  "feed.empty": "Quiet so far. Say the first word to the teacher.",
  "feed.more": "Show {count} more",
  "feed.teacher": "Teacher",
  "feed.learner": "You",
  "feed.server": "Server",
  "feed.answer.unknown": "said they do not know",
  "feed.answer.choice": "chose option {n}",
  "feed.answer.confidence": "confidence {value}",
  "feed.verdict.passed": "correct",
  "feed.verdict.notyet": "not yet",
  "card.caption.choice": "check · choice",
  "card.caption.explain": "check · free answer",
  "card.open": "open",
  "card.closed": "closed",
  "card.confidence": "confidence",
  "card.reasoning": "how I reasoned",
  "card.answer": "Answer",
  "card.dontknow": "I do not know",
  "card.pending": "sent, waiting for the verdict…",
  "card.your-answer": "your answer: {answer} · confidence {confidence}",
  "card.answer.unknown": "I do not know",
  "card.passed": "correct",
  "card.notyet": "not yet",
  "card.reason.mismatched": "That option doesn't fit. Go back to the conversation — the teacher will ask a new question.",
  "card.reason.unknown": "Honest — 'I don't know' is recorded. We'll return to it later.",
  "card.reason.no_answer": "No answer came through — pick an option or write a line.",
  "card.reason.reference-item": "A point of the reference is missing — say it in your own words.",
  "card.reason.title": "server code: {code}",
  "card.judge.wait": "the grader did not answer; your answer is saved, the question is still open",
  "card.grade-again": "Ask to grade again",
  "card.hint": "↑↓ move · Enter selects · Esc clears the choice",
  "feed.note.claim": "knowledge node",
  "feed.note.plan_node": "plan node",
  "feed.note.goal": "lesson goal",
  "feed.note.phase": "phase change",
  "feed.note.step_opened": "step opened",
  "feed.note.step_accepted": "step accepted",
  "feed.note.limit_hit": "turn limit hit",
  "feed.note.contradiction": "contradiction",
  "feed.note.turn_stopped": "turn stopped",
  "turn.speaking": "the teacher is speaking…",
  "turn.stop": "stop",
  "turn.retry": "try the turn again",
  "composer.label": "Say to the teacher",
  "composer.placeholder": "say to the teacher…",
  "composer.say": "Say",
  "composer.notanswer": "This is not the check answer — answer inside the card.",
  "focus.hint": "Focus is visible: Tab, Shift+Tab",
};

const DICTIONARIES: Record<Language, Record<Key, string>> = { ru, en };

/** Fills {name} slots. An unfilled slot stays visible instead of vanishing. */
export function format(template: string, params: Record<string, string | number> = {}): string {
  return template.replaceAll(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  );
}

/**
 * Keys whose value is written in the language it names: a language chooser
 * says "Русский" in Cyrillic even in the english interface.
 */
export const NATIVE_NAMES: readonly Key[] = ["lang.switch"];

export function translate(language: Language, key: Key, params?: Record<string, string | number>): string {
  const table = DICTIONARIES[language];
  const template = table[key] ?? ru[key] ?? key;
  return format(template, params);
}

const STORAGE_KEY = "lth.language";

export function readLanguage(storage: Pick<Storage, "getItem" | "setItem"> | undefined): Language {
  const stored = storage?.getItem(STORAGE_KEY);
  return LANGUAGES.includes(stored as Language) ? (stored as Language) : "ru";
}

export function saveLanguage(storage: Pick<Storage, "setItem"> | undefined, language: Language): void {
  storage?.setItem(STORAGE_KEY, language);
}

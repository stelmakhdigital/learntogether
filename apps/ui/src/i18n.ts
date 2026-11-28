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

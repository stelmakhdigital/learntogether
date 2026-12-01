// RU by default, EN second; a missing key shows the key itself — a silent
// fallback to another language hides gaps from the user.
export type Lang = "ru" | "en";

type Dictionary = Record<string, string>;

const ru: Dictionary = {
  "app.title": "Учимся вместе",
  "sessions.new": "Новая сессия",
  "sessions.placeholder.title": "Название темы",
  "sessions.empty": "Сессий пока нет — начните с темы, которую хотите разобрать",
  "sessions.loading": "Загружаем сессии…",
  "sessions.error": "Не удалось загрузить сессии",
  "sessions.retry": "Повторить",
  "lang.label": "Язык",
  "theme.label": "Тема",
};

const en: Dictionary = {
  "app.title": "Learn together",
  "sessions.new": "New session",
  "sessions.placeholder.title": "Topic title",
  "sessions.empty": "No sessions yet — start with a topic you want to master",
  "sessions.loading": "Loading sessions…",
  "sessions.error": "Could not load sessions",
  "sessions.retry": "Retry",
  "lang.label": "Language",
  "theme.label": "Theme",
};

const dictionaries: Record<Lang, Dictionary> = { ru, en };

export function keys(): string[] {
  return Object.keys(dictionaries.ru);
}

export function translate(lang: Lang, key: string, vars: Record<string, string> = {}): string {
  let text = dictionaries[lang][key] ?? dictionaries.ru[key] ?? key;
  if (dictionaries[lang][key] === undefined) text = `?? ${key}`;
  for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, value);
  return text;
}

/** A key must exist in every language: the gate test walks keys(). */
export function hasKey(lang: Lang, key: string): boolean {
  return dictionaries[lang][key] !== undefined;
}

/** Language names stay in their own language by UI convention — they live here,
 * not in a component, so the screen-string gate keeps its word. */
export const LANG_OPTIONS: { code: Lang; label: string }[] = [
  { code: "ru", label: "Русский" },
  { code: "en", label: "English" },
];

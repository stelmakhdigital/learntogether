// RU by default, EN second; a missing key shows the key itself — a silent
// fallback to another language hides gaps from the user.
export type Lang = "ru" | "en";

type Dictionary = Record<string, string>;

const ru: Dictionary = {
  "app.title": "Учимся вместе",
  "sessions.new": "Новая сессия",
  "sessions.placeholder.title": "Название темы",
  "sessions.search": "Поиск по урокам",
  "sessions.filter.all": "Все",
  "sessions.filter.waiting": "Ждут ответа",
  "sessions.pick": "Выбери урок слева или начни новый",
  "sessions.empty": "Сессий пока нет — начните с темы, которую хотите разобрать",
  "sessions.loading": "Загружаем сессии…",
  "sessions.error": "Не удалось загрузить сессии",
  "sessions.retry": "Повторить",
  "lang.label": "Язык",
  "theme.label": "Тема",
  "sessions.placeholder": "Новая тема…",
  "sessions.add": "Создать",
  "nav.lessons": "Уроки",
  "nav.graph": "Граф",
  "graph.search": "Поиск по узлам",
  "graph.search.none": "Ничего не найдено",
  "graph.node.panel": "Узел графа",
  "graph.node.close": "Закрыть",
  "graph.node.rating": "рейтинг",
  "graph.node.due": "повтор",
  "graph.node.lonely": "Узел пока ни с чем не связан",
  "node.kind.concept": "понятие",
  "node.kind.aim": "цель",
  "node.kind.source": "источник",
  "node.kind.question": "вопрос",
  "link.supports.out": "опирается на",
  "link.supports.in": "держит этот узел",
  "link.refutes.out": "ставит под вопрос",
  "link.refutes.in": "ставит под вопрос этот узел",
  "link.covers.out": "покрывает",
  "link.covers.in": "покрыт",
  "state.loading": "Загрузка…",
  "state.error": "Не получилось загрузить урок",
  "state.offline": "Локальный сервер не отвечает",
  "state.retry": "Повторить",
  "graph.error": "Граф не загрузился",
  "graph.empty": "Узлов пока нет — они рождаются из принятых проверок",
  "lesson.back": "К списку",
  "lesson.loading": "Открываем урок…",
  "lesson.error": "Урок не загрузился",
  "lesson.empty": "Урок начнётся с вашего ответа на пару вопросов",
  "lesson.start": "Начать урок",
  "lesson.turn": "Продолжить",
  "lesson.working": "Учитель думает…",
  "lesson.send": "Ответить",
  "lesson.placeholder": "Ваш ответ…",
  "lesson.usage": "токены в/из",
  "lesson.confidence": "Уверен на",
  "lesson.reasoning": "Как я рассуждал (необязательно)",
  "lesson.stop": "Стоп",
  "lesson.answer.unknown": "Не знаю",
  "lesson.answer.free": "Напиши ответ своими словами",
  "lesson.answer.send": "Отправить ответ",
  "lesson.answer.pass": "Пропустить",
  "verdict.correct": "Верно",
  "verdict.incorrect": "Неверно",
  "verdict.unknown_admitted": "Честное «не знаю»",
  "verdict.no_answer": "Без ответа",
};

const en: Dictionary = {
  "app.title": "Learn together",
  "sessions.new": "New session",
  "sessions.placeholder.title": "Topic title",
  "sessions.search": "Search lessons",
  "sessions.filter.all": "All",
  "sessions.filter.waiting": "Waiting for an answer",
  "sessions.pick": "Pick a lesson on the left or start a new one",
  "sessions.empty": "No sessions yet — start with a topic you want to master",
  "sessions.loading": "Loading sessions…",
  "sessions.error": "Could not load sessions",
  "sessions.retry": "Retry",
  "lang.label": "Language",
  "theme.label": "Theme",
  "sessions.placeholder": "New topic…",
  "sessions.add": "Create",
  "nav.lessons": "Lessons",
  "nav.graph": "Graph",
  "graph.search": "Search nodes",
  "graph.search.none": "Nothing found",
  "graph.node.panel": "Graph node",
  "graph.node.close": "Close",
  "graph.node.rating": "rating",
  "graph.node.due": "review",
  "graph.node.lonely": "The node has no links yet",
  "node.kind.concept": "concept",
  "node.kind.aim": "aim",
  "node.kind.source": "source",
  "node.kind.question": "question",
  "link.supports.out": "builds on",
  "link.supports.in": "holds this node",
  "link.refutes.out": "questions",
  "link.refutes.in": "questions this node",
  "link.covers.out": "covers",
  "link.covers.in": "covered by",
  "state.loading": "Loading…",
  "state.error": "The lesson could not be loaded",
  "state.offline": "The local server is not answering",
  "state.retry": "Retry",
  "graph.error": "The graph did not load",
  "graph.empty": "No nodes yet — they are born from accepted checks",
  "lesson.back": "Back to list",
  "lesson.loading": "Opening the lesson…",
  "lesson.error": "The lesson did not load",
  "lesson.empty": "The lesson starts with a couple of questions for you",
  "lesson.start": "Start the lesson",
  "lesson.turn": "Continue",
  "lesson.working": "The teacher is thinking…",
  "lesson.send": "Answer",
  "lesson.placeholder": "Your answer…",
  "lesson.usage": "tokens in/out",
  "lesson.confidence": "Confidence",
  "lesson.reasoning": "How I reasoned (optional)",
  "lesson.stop": "Stop",
  "lesson.answer.unknown": "I don't know",
  "lesson.answer.free": "Answer in your own words",
  "lesson.answer.send": "Submit answer",
  "lesson.answer.pass": "Skip",
  "verdict.correct": "Correct",
  "verdict.incorrect": "Incorrect",
  "verdict.unknown_admitted": "Honest \"I don't know\"",
  "verdict.no_answer": "No answer",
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

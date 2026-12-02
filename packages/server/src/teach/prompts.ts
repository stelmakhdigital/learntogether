// The words the app puts in front of each model role. They live here — one
// place — so the runtime, the settings screen and the tests read the same
// defaults. A stored override replaces the default text for that role, and
// the UI always shows which of the two is in use.
import { getSetting, setSetting, type Db } from "@lth/data";

export const PROMPT_ROLES = ["teacher", "evaluator", "sidechat"] as const;
export type PromptRole = (typeof PROMPT_ROLES)[number];

export const PROMPT_MAX = 8_000;

/** Teacher text is a prefix; the phase briefing is method, not voice, and an
 * override cannot take it away — it is appended after this text at the seam. */
export const DEFAULT_PROMPTS: Record<PromptRole, string> = {
  teacher: "Ты учитель. Работай инструментами; право на них даёт фаза.",
  evaluator:
    'Ты оценщик ответа ученика. Сопоставь ответ с пунктами. Ответь строго JSON вида {"ok": true|false, "why": "одно предложение"} — ок только если покрыты все пункты.',
  sidechat:
    "Ты отвечаешь на один вопрос ученика про фрагмент урока. Не задавай вопросов, не ведай урок, не зови инструменты: объясни коротко и по делу.",
};

export function promptFor(db: Db, role: PromptRole): string {
  const stored = getSetting(db, `prompt.${role}`);
  return stored === undefined || stored === null || stored === "" ? DEFAULT_PROMPTS[role] : stored;
}

/** Empty string clears the wish; anything else is stored as given, capped. */
export function setPromptOverride(db: Db, role: PromptRole, text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") {
    setSetting(db, `prompt.${role}`, "");
    return DEFAULT_PROMPTS[role];
  }
  const value = trimmed.slice(0, PROMPT_MAX);
  setSetting(db, `prompt.${role}`, value);
  return value;
}

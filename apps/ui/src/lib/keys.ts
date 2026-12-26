/** Keyboard rules are pure: the component listens once and asks what an event
 * means. Typing in a field outranks any shortcut — a key pressed into text
 * belongs to the text. */
export type KeyAction =
  | "send"
  | "help"
  | "new"
  | "search"
  | "palette"
  | "feedUp"
  | "feedDown"
  | "sheetUp"
  | "sheetDown"
  | "blur"
  | "close";

export function keyAction(event: {
  key: string;
  metaKey?: boolean | undefined;
  ctrlKey?: boolean | undefined;
  shiftKey?: boolean | undefined;
  target?: EventTarget | null;
}): KeyAction | null {
  const target = event.target as
    { tagName?: string; isContentEditable?: boolean } | null | undefined;
  const tag = target?.tagName ?? "";
  const typing =
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target?.isContentEditable === true;
  if (
    (event.metaKey === true || event.ctrlKey === true) &&
    event.key === "Enter"
  )
    return "send";
  if (
    (event.metaKey === true || event.ctrlKey === true) &&
    event.key.toLowerCase() === "k"
  )
    return "palette";
  // Esc keeps the work: leaving a field that holds text must not close the sheet
  // that holds the draft, so the first Esc only lets go of the field.
  if (event.key === "Escape") {
    if (!typing) return "close";
    const value = (target as { value?: unknown } | null | undefined)?.value;
    return typeof value === "string" && value !== "" ? "blur" : "close";
  }
  if (typing) return null;
  if (event.key === "ArrowUp") return "sheetUp";
  if (event.key === "ArrowDown") return "sheetDown";
  if (
    event.key === "j" &&
    event.metaKey !== true &&
    event.ctrlKey !== true &&
    event.shiftKey !== true
  )
    return "feedDown";
  if (
    event.key === "k" &&
    event.metaKey !== true &&
    event.ctrlKey !== true &&
    event.shiftKey !== true
  )
    return "feedUp";
  if (event.key === "?") return "help";
  // «/» в шаблоне подписан у поля поиска: подсказка обязана работать,
  // иначе это украшение, а не подсказка
  if (event.key === "/" && event.metaKey !== true && event.ctrlKey !== true)
    return "search";
  if (
    event.key === "n" &&
    event.metaKey !== true &&
    event.ctrlKey !== true &&
    event.shiftKey !== true
  )
    return "new";
  return null;
}
/** What Ctrl/Cmd+Enter means right now. The screen offers exactly one main
 * action per state, and the chord must not know more than the screen does:
 * with an open question and an empty line it used to start a fresh teacher
 * turn, which read as «the button did not press, and the lesson drove itself».
 */
export type SendIntent = "say" | "focus" | "turn" | "wait";

export function sendIntent(input: {
  /** what is on the line: words make it a message (or an answer with a pick) */
  words: string;
  /** a question waits for this learner */
  awaiting: boolean;
  /** the teacher is mid-turn */
  busy: boolean;
}): SendIntent {
  if (input.words.trim() !== "") return "say";
  if (input.awaiting && !input.busy) return "focus";
  if (!input.busy) return "turn";
  return "wait";
}

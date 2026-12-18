/** Keyboard rules are pure: the component listens once and asks what an event
 * means. Typing in a field outranks any shortcut — a key pressed into text
 * belongs to the text. */
export type KeyAction = "send" | "help" | "new" | "palette" | "feedUp" | "feedDown" | "sheetUp" | "sheetDown" | "blur" | "close";

export function keyAction(event: {
  key: string;
  metaKey?: boolean | undefined;
  ctrlKey?: boolean | undefined;
  shiftKey?: boolean | undefined;
  target?: EventTarget | null;
}): KeyAction | null {
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  const tag = target?.tagName ?? "";
  const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true;
  if ((event.metaKey === true || event.ctrlKey === true) && event.key === "Enter") return "send";
  if ((event.metaKey === true || event.ctrlKey === true) && event.key.toLowerCase() === "k") return "palette";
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
  if (event.key === "j" && event.metaKey !== true && event.ctrlKey !== true && event.shiftKey !== true) return "feedDown";
  if (event.key === "k" && event.metaKey !== true && event.ctrlKey !== true && event.shiftKey !== true) return "feedUp";
  if (event.key === "?" ) return "help";
  if (event.key === "n" && event.metaKey !== true && event.ctrlKey !== true && event.shiftKey !== true) return "new";
  return null;
}

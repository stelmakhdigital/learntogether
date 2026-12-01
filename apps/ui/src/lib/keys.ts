/** Keyboard rules are pure: the component listens once and asks what an event
 * means. Typing in a field outranks any shortcut — a key pressed into text
 * belongs to the text. */
export type KeyAction = "send" | "help" | "new";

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
  if (typing) return null;
  if (event.key === "?" ) return "help";
  if (event.key === "n" && event.metaKey !== true && event.ctrlKey !== true && event.shiftKey !== true) return "new";
  return null;
}

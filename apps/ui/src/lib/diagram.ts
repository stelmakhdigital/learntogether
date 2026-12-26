/** A mermaid fence is drawn, not read, so the prose habits that walk into it
 * carry no meaning and break the drawing instead:
 *
 *  - backticks. Teacher speech is told to wrap every identifier in them, and
 *    mermaid refuses a label that opens with a code span and keeps prose behind
 *    it: a node written as ["`nil` значит «нет значения»"] is a parse error, and
 *    the whole scheme falls back to raw text on the screen. A diagram cannot
 *    paint a code span anyway, so the ticks go and the identifier stays letter
 *    for letter.
 *  - a line that is only an ellipsis. «…» is how the teacher writes «and so on»
 *    inside a sketch; it is not a statement, and one such line loses the picture.
 *
 * Both are removals of markup only: no node, edge or letter of an identifier is
 * invented or dropped. A scheme that still does not parse keeps showing its
 * source as code, so nothing here can silently redraw a lesson into something it
 * never said. */
export function normalizeDiagram(source: string): string {
  return source
    .replace(/`/g, "")
    .split("\n")
    .filter((line) => !/^\s*(?:[…⋯⋮]|\.{3,})\s*$/.test(line))
    .join("\n")
    .trim();
}

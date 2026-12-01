/** Which wording this round asks with. The round count comes from the server
 * (the node's FSRS reps), so the rotation is the same on every screen. */
export function pickCue(cue: string, variants: readonly string[], reps: number): string {
  const all = [cue, ...variants];
  return all[Math.abs(reps) % all.length] ?? cue;
}

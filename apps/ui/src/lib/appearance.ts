/** Learner-side look, applied on top of the chosen theme and stored locally:
 * it changes nothing that could corrupt learning data. The editor writes
 * token overrides one by one — every value that is not on the whitelist or
 * not a plain hex color is dropped, never trusted into a stylesheet. */

export type Appearance = {
  scale: number; // interface zoom, percent
  compact: boolean; // tighter session rows
  overrides: Record<string, string>; // token -> color
};

export const DEFAULT_APPEARANCE: Appearance = { scale: 100, compact: false, overrides: {} };

/** The colors a person may legitimately want to tune. Everything else
 * (shadows, fonts, radii) is the theme author's call, not an editor's. */
export const OVERRIDE_TOKENS: readonly string[] = [
  "--bg",
  "--bg-raised",
  "--bg-sunken",
  "--ink",
  "--ink-muted",
  "--ink-faint",
  "--line",
  "--line-strong",
  "--accent",
  "--accent-ink",
  "--ok",
  "--warn",
  "--bad",
  "--graph-aim",
  "--graph-source",
  "--graph-question",
];

const COLOR_SAFE = /^#[0-9a-fA-F]{6}$/;

export function parseAppearance(raw: unknown): Appearance {
  if (typeof raw !== "object" || raw === null) return DEFAULT_APPEARANCE;
  const r = raw as Record<string, unknown>;
  const scale =
    typeof r.scale === "number" && Number.isFinite(r.scale) ? Math.min(160, Math.max(80, Math.round(r.scale))) : 100;
  const overrides: Record<string, string> = {};
  if (typeof r.overrides === "object" && r.overrides !== null) {
    for (const [key, value] of Object.entries(r.overrides as Record<string, unknown>)) {
      if (OVERRIDE_TOKENS.includes(key) && typeof value === "string" && COLOR_SAFE.test(value)) {
        overrides[key] = value;
      }
    }
  }
  return { scale, compact: r.compact === true, overrides };
}

/** The stylesheet the editor produces. One block, appended after theme css,
 * so the same specificity plus document order is all the override needs. */
export function appearanceCss(a: Appearance): string {
  const body = Object.entries(a.overrides)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  const zoom = a.scale === 100 ? "" : `html{zoom:${a.scale}%}`;
  const tokens = body === "" ? "" : `:root{${body}}`;
  return `${zoom}${tokens}`;
}

export function loadAppearance(): Appearance {
  try {
    return parseAppearance(JSON.parse(localStorage.getItem("lth.appearance") ?? "null"));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearance(a: Appearance): void {
  localStorage.setItem("lth.appearance", JSON.stringify(a));
}

/** Learner-side look, applied on top of the chosen theme and stored locally:
 * it changes nothing that could corrupt learning data. The editor writes
 * token overrides one by one — every value that is not on the whitelist or
 * not a plain hex color is dropped, never trusted into a stylesheet. */

export type Appearance = {
  scale: number; // interface zoom, percent
  text: number; // lesson text size, percent of the type scale
  compact: boolean; // tighter session rows
  overrides: Record<string, string>; // token -> color
};

export const DEFAULT_APPEARANCE: Appearance = { scale: 100, text: 100, compact: false, overrides: {} };

/** The type scale, as tokens.css declares it. Text size is these tokens and
 * nothing else: chrome with hand-picked pixels (map capsule, corner labels)
 * stays chrome, and what grows is the text a person reads. */
const TYPE_SCALE: readonly [string, number][] = [
  ["--fs-nano", 9],
  ["--fs-micro", 10],
  ["--fs-cap", 11],
  ["--fs-control", 12],
  ["--fs-row", 13],
  ["--fs-body", 14],
  ["--fs-prose", 15],
  ["--fs-lead", 16],
];

const SCALE_MIN = 70;
const SCALE_MAX = 200;
const TEXT_MIN = 90;
const TEXT_MAX = 170;

function percent(raw: unknown, min: number, max: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.round(raw))) : 100;
}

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
  const scale = percent(r.scale, SCALE_MIN, SCALE_MAX);
  const text = percent(r.text, TEXT_MIN, TEXT_MAX);
  const overrides: Record<string, string> = {};
  if (typeof r.overrides === "object" && r.overrides !== null) {
    for (const [key, value] of Object.entries(r.overrides as Record<string, unknown>)) {
      if (OVERRIDE_TOKENS.includes(key) && typeof value === "string" && COLOR_SAFE.test(value)) {
        overrides[key] = value;
      }
    }
  }
  return { scale, text, compact: r.compact === true, overrides };
}

/** The stylesheet the editor produces. One block, appended after theme css,
 * so the same specificity plus document order is all the override needs. */
export function appearanceCss(a: Appearance): string {
  const body = Object.entries(a.overrides)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  const zoom = a.scale === 100 ? "" : `html{--zoom:${a.scale / 100};zoom:${a.scale}%}`;
  const type =
    a.text === 100
      ? ""
      : `:root{${TYPE_SCALE.map(([name, px]) => `${name}:${Math.round((px * a.text) / 100)}px`).join(";")}}`;
  const tokens = body === "" ? "" : `:root{${body}}`;
  return `${zoom}${type}${tokens}`;
}

/** Slider bounds, shown to the person rather than guessed in the markup. */
export const SCALE_RANGE = { min: SCALE_MIN, max: SCALE_MAX };
export const TEXT_RANGE = { min: TEXT_MIN, max: TEXT_MAX };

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

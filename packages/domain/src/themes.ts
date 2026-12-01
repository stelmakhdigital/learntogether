/** Theme presets (docs/design.md): a preset is a name plus token overrides.
 * Only known design tokens are admitted, and values are the plain CSS subset —
 * a preset file is data, not a stylesheet that can rewrite the app. */
export const THEME_TOKENS: readonly string[] = [
  "--accent", "--accent-ink", "--bad", "--bg", "--bg-raised", "--bg-sunken", "--ease",
  "--focus-ring", "--font-body", "--font-display", "--font-mono",
  "--graph-aim", "--graph-edge", "--graph-fog", "--graph-node", "--graph-question", "--graph-source",
  "--ink", "--ink-faint", "--ink-muted", "--line", "--line-strong", "--motion", "--motion-fast",
  "--ok", "--overlay", "--r-lg", "--r-md", "--r-sm", "--shadow-1", "--shadow-2",
  "--space-1", "--space-2", "--space-3", "--space-4", "--space-6", "--space-8", "--warn",
];

const VALUE_SAFE = /^[0-9A-Za-z#%(),.\/ -]{1,80}$/;
export const THEME_NAME_SAFE = /^[A-Za-z0-9._-]{1,40}$/;

export type ThemePreset = { name: string; tokens: Record<string, string> };

/** Parse a preset file; null when it is not one. Unknown tokens are dropped,
 * unsafe values drop the whole preset — half a theme is worse than none. */
export function parseThemePreset(raw: unknown): ThemePreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as { name?: unknown; tokens?: unknown };
  if (typeof p.name !== "string" || !THEME_NAME_SAFE.test(p.name)) return null;
  if (typeof p.tokens !== "object" || p.tokens === null || Array.isArray(p.tokens)) return null;
  const tokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(p.tokens as Record<string, unknown>)) {
    if (!THEME_TOKENS.includes(key) || typeof value !== "string" || !VALUE_SAFE.test(value)) return null;
    tokens[key] = value;
  }
  if (Object.keys(tokens).length === 0) return null;
  return { name: p.name, tokens };
}

export function parseThemePresetList(raw: unknown): ThemePreset[] | null {
  if (!Array.isArray(raw)) return null;
  const presets: ThemePreset[] = [];
  for (const item of raw) {
    const preset = parseThemePreset(item);
    if (preset === null) return null;
    presets.push(preset);
  }
  return presets;
}

/** CSS for a preset, scoped to its own data-theme value. */
export function presetCss(preset: ThemePreset): string {
  const body = Object.entries(preset.tokens)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  return `[data-theme="custom:${preset.name}"]{${body}}`;
}

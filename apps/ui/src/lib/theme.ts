import type { ThemePreset } from "../api.ts";

/** CSS for a preset, scoped to its own data-theme value. The server validated
 * the tokens; this function only writes them out. */
export function presetCss(preset: ThemePreset): string {
  const body = Object.entries(preset.tokens)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  return `[data-theme="custom:${preset.name}"]{${body}}`;
}

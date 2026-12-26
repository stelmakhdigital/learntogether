/** Visual variants live here as data, not as a fork of the component tree:
 * the same screens wear a different lens through html[data-look].
 *
 * While the surfaces converge on one approved template (mockups/ux-template)
 * the look is locked, and the lock has to reach the address bar too. A stale
 * `?look=` in a bookmark or an old comparison link silently moves the window
 * onto another layer — and every fix of 2026-12-25 (the answer bar that would
 * not answer, the feed riding over the answer strip) lives in the v2 layer
 * only. A person who reloaded and still saw the old UI was being served a
 * different lens, not an old build. */
export const LOOKS = ["v2", "modern", "ref", "hybrid", "tight", "base"] as const;

export const VISUAL_LOCK = true;
export const LOCK_LOOK = "v2";
export const LOCK_THEME = "dark-ink";
export const LOCK_THEME_LIST = [
  "dark-ink",
  "coal-paper",
  "light-paper",
  "high-contrast",
  "sepia",
] as const;

export type LookChoice = { look: string; /** адрес нужно почистить от ?look= */ clearParam: boolean };

const known = (value: string): boolean =>
  (LOOKS as readonly string[]).includes(value);

/** What this window should wear, and whether the address lied about it. */
export function resolveLook(fromUrl: string | null, stored: string | null): LookChoice {
  if (VISUAL_LOCK) {
    // ссылка «посмотри на другой лук» не имеет права уводить окно с продукта
    return { look: LOCK_LOOK, clearParam: fromUrl !== null };
  }
  if (fromUrl !== null && known(fromUrl)) {
    return { look: fromUrl, clearParam: true };
  }
  if (stored !== null && known(stored)) return { look: stored, clearParam: false };
  return { look: "v2", clearParam: false };
}

/** The same rule for the palette: one address, one look, one light. */
export function resolveTheme(
  fromUrl: string | null,
  stored: string | null,
): LookChoice {
  if (VISUAL_LOCK) {
    return { look: LOCK_THEME, clearParam: fromUrl !== null };
  }
  if (fromUrl !== null && (LOCK_THEME_LIST as readonly string[]).includes(fromUrl)) {
    return { look: fromUrl, clearParam: true };
  }
  if (stored !== null && (LOCK_THEME_LIST as readonly string[]).includes(stored)) {
    return { look: stored, clearParam: false };
  }
  return { look: LOCK_THEME, clearParam: false };
}

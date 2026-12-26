/** The map is the home surface: it never unmounts, screens arrive as sheets over
 * it. Every rule about which surface is open, how tall its sheet sits and where
 * the hash points lives here as pure functions, so the transitions are testable
 * without a browser. The contract is docs/shell.md.
 */

export type Surface = "none" | "lessons" | "lesson" | "reviews" | "decks" | "chains" | "plans" | "settings";
export type SheetState = "peek" | "half" | "full";

export type Shell = {
  surface: Surface;
  /** lesson id when surface === "lesson", null otherwise */
  session: string | null;
  sheet: SheetState;
  drawer: boolean;
  /** where a surface was last left, so a person's choice survives a round trip */
  memory: Partial<Record<Surface, SheetState>>;
};

/** A lesson deserves the tallest sheet: reading a teacher beats scanning a list. */
export const DEFAULT_SHEET: Record<Surface, SheetState> = {
  none: "half",
  lessons: "half",
  lesson: "full",
  reviews: "half",
  decks: "half",
  // цепочки — список во всю высоту, как список сессий в оригинале
  chains: "full",
  // путь к цели читают целиком: на half steps режутся
  plans: "full",
  // настройки читаются построчно: на half они режутся
  settings: "full",
};

/** Ящик = «рейл развёрнут», а не «рейл есть»: на широком окне рейл постоянен
 * (свёрнутый — полоса в 56px), поэтому открыть поверхность — не повод его прятать.
 * На телефоне рейл — выдвижный, там его прячет CSS над листом. */
export const SHEET_KEEPS_RAIL = true;

const SURFACES: Surface[] = ["none", "lessons", "lesson", "reviews", "decks", "chains", "plans", "settings"];

export function shellFromHash(hash: string): Shell {
  const raw = hash.replace(/^#/, "");
  const base: Shell = { surface: "none", session: null, sheet: "half", drawer: true, memory: {} };
  // рейл остаётся развёрнутым над листом: очередь уроков читают, не сворачивая урок
  // Only the map names the drawer in an address: over a sheet it is noise.
  // Высота берётся из DEFAULT_SHEET: адрес и клик должны открывать одну и ту
  // же поверхность, иначе #chains приходит половиной экрана, а «Цепочки» из
  // меню — во всю, и список режется по-разному.
  const overSheet = (surface: Surface, session: string | null = null): Shell => ({
    ...base,
    surface,
    session,
    sheet: DEFAULT_SHEET[surface],
    drawer: SHEET_KEEPS_RAIL,
  });
  if (raw.startsWith("ses_")) return overSheet("lesson", raw);
  if (raw === "lessons") return overSheet("lessons");
  if (raw === "reviews") return overSheet("reviews");
  if (raw === "decks") return overSheet("decks");
  if (raw === "chains") return overSheet("chains");
  if (raw === "plans") return overSheet("plans");
  if (raw === "settings") return overSheet("settings");
  // An empty address is the map with the list at hand; #graph is the map alone.
  return { ...base, drawer: raw !== "graph" };
}

export function hashOf(shell: Shell): string {
  if (shell.surface === "lesson") return shell.session === null ? "lessons" : shell.session;
  if (shell.surface === "none") return shell.drawer ? "" : "graph";
  return shell.surface;
}

/** Opening a surface is how every navigation ends up here. */
export function openShell(current: Shell, surface: Surface, session: string | null = null): Shell {
  if (surface === "none") return closeShell(current);
  const sheet = current.memory[surface] ?? DEFAULT_SHEET[surface];
  return {
    ...current,
    surface,
    session: surface === "lesson" ? session : null,
    sheet,
    drawer: SHEET_KEEPS_RAIL,
  };
}

/** Closing lands on the map with the list within reach — never on a blank canvas. */
export function closeShell(current: Shell): Shell {
  return { ...current, surface: "none", session: null, drawer: true };
}

export function stepSheet(current: Shell, dir: "up" | "down"): Shell {
  const order: SheetState[] = ["peek", "half", "full"];
  const at = order.indexOf(current.sheet);
  const next = order[Math.min(order.length - 1, Math.max(0, at + (dir === "up" ? 1 : -1)))] ?? current.sheet;
  // An arrow never closes a sheet: leaving a surface is always an explicit action.
  return { ...current, sheet: next, memory: { ...current.memory, [current.surface]: next } };
}

export function setSheet(current: Shell, state: SheetState): Shell {
  return { ...current, sheet: state, memory: { ...current.memory, [current.surface]: state } };
}

export function setDrawer(current: Shell, open: boolean): Shell {
  return { ...current, drawer: open };
}

/** Bring an address in line with what is on screen. The address names a place,
 * never how tall a sheet was left: a late hashchange (our own write, or back/forward
 * into the same place) must not snap the sheet back to its default height. */
export function reconcileHash(current: Shell, hash: string): Shell {
  const next = shellFromHash(hash);
  if (next.surface === current.surface && next.session === current.session) {
    return next.drawer === current.drawer ? current : { ...current, drawer: next.drawer };
  }
  return { ...next, sheet: current.memory[next.surface] ?? next.sheet, memory: current.memory };
}

/** Only for tests and diagnostics: is the shape something the hash could produce. */
export function isSurface(value: string): value is Surface {
  return (SURFACES as string[]).includes(value);
}

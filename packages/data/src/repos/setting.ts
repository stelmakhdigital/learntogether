import { parseFsrsSettings, systemClock, type FsrsSettings } from "@lth/domain";
import type { Db } from "../migrate.ts";

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare("select value from setting where key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare(
    "insert into setting (key, value, updated_at) values (?, ?, ?) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at",
  ).run(key, value, systemClock().toISOString());
}

export type ProviderConfig = {
  base: string;
  /** The teaching model: carries the lesson, is what the per-session picker picks. */
  model: string;
  /** The grading model: verdicts ride on it, so it is usually the cheaper one.
   * Empty means the teaching model grades too. */
  cheap: string;
  apiKey: string;
  /** Price per million tokens, whatever currency the learner writes. Numbers
   * on screen must name their source; this is where the cost line's comes from. */
  priceIn: number;
  priceOut: number;
};

/** The provider lives under one key; an empty string means «unset». */
export function getProvider(db: Db): ProviderConfig | null {
  const raw = getSetting(db, "provider");
  if (raw === null) return null;
  try {
    const p = JSON.parse(raw) as Partial<ProviderConfig>;
    if (typeof p.base !== "string" || typeof p.model !== "string" || p.base === "" || p.model === "") return null;
    return {
      base: p.base,
      model: p.model,
      cheap: typeof p.cheap === "string" ? p.cheap : "",
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      priceIn: typeof p.priceIn === "number" && p.priceIn >= 0 ? p.priceIn : 0,
      priceOut: typeof p.priceOut === "number" && p.priceOut >= 0 ? p.priceOut : 0,
    };
  } catch {
    return null;
  }
}

export function setProvider(db: Db, config: ProviderConfig): void {
  setSetting(db, "provider", JSON.stringify(config));
}

/** The learner's FSRS wishes, read back sanitized: retention, steps, day start.
 * Stored as JSON under "fsrs"; invalid fields fall back one by one. */
export function getFsrsSettings(db: Db): FsrsSettings {
  const raw = getSetting(db, "fsrs");
  let parsed: unknown = null;
  if (raw !== undefined && raw !== null && raw !== "") {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
  }
  return parseFsrsSettings(parsed);
}

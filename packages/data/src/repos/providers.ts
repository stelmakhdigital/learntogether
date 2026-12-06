// Where the endpoints live: the setting table, one JSON document + one key row
// per preset. Keys are separate on purpose — the export strips them by name and
// never by walking a JSON tree it would have to understand.
import { parseProviderList, type ProviderList, type ProviderPreset } from "@lth/domain";
import type { Db } from "../migrate.ts";
import { getProvider, getSetting, setSetting } from "./setting.ts";

const LIST_KEY = "***";
const keyRow = (id: string): string => `provider.key.${id}`;

/** The single saved provider (D-015) becomes a preset on read, so one code path
 * answers for both shapes. Writing the list materializes it; the old row is
 * then only a source we already moved out of. */
export const LEGACY_ID = "prv_legacy";

export function listProviders(db: Db): ProviderList {
  const raw = getSetting(db, LIST_KEY);
  if (raw !== null && raw !== "") {
    try {
      const list = parseProviderList(JSON.parse(raw) as unknown);
      if (list.presets.length > 0) return list;
    } catch {
      // A broken document must not hide the working endpoint: fall through.
    }
  }
  const legacy = getProvider(db);
  if (legacy === null) return { active: "", presets: [] };
  return {
    active: LEGACY_ID,
    presets: [
      {
        id: LEGACY_ID,
        name: legacy.model,
        base: legacy.base,
        model: legacy.model,
        cheap: legacy.cheap,
        priceIn: legacy.priceIn,
        priceOut: legacy.priceOut,
      },
    ],
  };
}

export function saveProviders(db: Db, list: ProviderList): void {
  setSetting(db, LIST_KEY, JSON.stringify(list));
}

/** A preset's key, or "" when the learner never set one. Empty is a fact, not
 * an error: the transport goes without an Authorization header and the address
 * says whether that is right (loopback servers often ask for nothing). */
export function providerKey(db: Db, id: string): string {
  const stored = getSetting(db, keyRow(id));
  if (stored !== null) return stored;
  return id === LEGACY_ID ? (getProvider(db)?.apiKey ?? "") : "";
}

/** Writing "" clears the key: an empty form field keeps the saved one, and the
 * screen says so — clearing a key by forgetting to paste it is how an evening
 * of lessons dies on a 401. */
export function setProviderKey(db: Db, id: string, key: string | null): void {
  if (key === null) return;
  setSetting(db, keyRow(id), key.trim());
}

export function activePreset(db: Db): ProviderPreset | null {
  const list = listProviders(db);
  return list.presets.find((preset) => preset.id === list.active) ?? null;
}

// Provider presets: what the app may call, and what it would send there.
//
// Two rules shape this file. A preset is a *named* endpoint the learner keeps
// (D-006): local work is the everyday path, a paid subscription is an explicit
// choice, so more than one endpoint must live side by side and one of them is
// active. And nothing leaves without being named: the same screen that shows
// the address shows what the next request would carry (chars of protocol,
// nodes of the map, one fragment quote) — a number on screen names its source.

export type ProviderPreset = {
  id: string;
  name: string;
  base: string;
  /** The teaching model: carries the lesson, is what the per-session picker picks. */
  model: string;
  /** The grading model; empty means the teaching model grades too. */
  cheap: string;
  /** Price per million tokens, whatever currency the learner writes. */
  priceIn: number;
  priceOut: number;
};

export type ProviderList = { active: string; presets: ProviderPreset[] };

export const PRESET_LIMIT = 12;
export const PRESET_NAME_MAX = 40;
export const PRESET_ID_RE = /^prv_[0-9a-z]{6,32}$/;

/** Why a preset cannot be saved, as a code the dictionary names. */
export function presetError(preset: { name: string; base: string; model: string }): "name" | "base" | "model" | null {
  if (preset.name.trim() === "" || preset.name.trim().length > PRESET_NAME_MAX) return "name";
  if (!isBaseUrl(preset.base)) return "base";
  if (preset.model.trim() === "") return "model";
  return null;
}

/** An http(s) origin with no credentials in it: a key does not belong in an
 * address, and a URL with `user:pass@` is how one leaks into a log line. */
export function isBaseUrl(raw: string): boolean {
  const value = raw.trim();
  if (value === "" || /\s/.test(value) || value.includes("@")) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const price = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

export function parsePreset(raw: unknown): ProviderPreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = text(r.id, 40);
  const base = text(r.base, 400);
  const model = text(r.model, 200);
  if (!PRESET_ID_RE.test(id) || base === "" || model === "") return null;
  return {
    id,
    name: text(r.name, PRESET_NAME_MAX) || model,
    base,
    model,
    cheap: text(r.cheap, 200),
    priceIn: price(r.priceIn),
    priceOut: price(r.priceOut),
  };
}

/** Reads back what we stored, dropping whatever does not hold up: a broken
 * entry is missing on screen, not half-applied, and the active id always
 * points at a preset that survived. */
export function parseProviderList(raw: unknown): ProviderList {
  const empty: ProviderList = { active: "", presets: [] };
  if (typeof raw !== "object" || raw === null) return empty;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const presets: ProviderPreset[] = [];
  for (const item of Array.isArray(r.presets) ? r.presets : []) {
    const preset = parsePreset(item);
    if (preset === null || seen.has(preset.id)) continue;
    seen.add(preset.id);
    presets.push(preset);
    if (presets.length >= PRESET_LIMIT) break;
  }
  const active = text(r.active, 40);
  return { active: presets.some((p) => p.id === active) ? active : (presets[0]?.id ?? ""), presets };
}

/** What the next model call would carry. The parts are a closed list on
 * purpose: a new thing leaving the app is a contract change, not a new row in
 * a loop. Counts come from the server (events, graph window, quote length, the
 * assembled briefing), so the screen repeats what the request is built from —
 * not what it hopes. Zero-count lines stay: a missing line could be read as
 * «nobody looked», while «0 nodes» is a promise about the map. */
export const OUTBOUND_PARTS = ["protocol", "aim", "graph", "quote", "briefing"] as const;
export type OutboundPart = (typeof OUTBOUND_PARTS)[number];

export type OutboundCount = { part: OutboundPart; count: number; chars: number };

export function outboundPlan(input: {
  protocolEvents: number;
  protocolChars: number;
  aim: string;
  graphNodes: number;
  graphEdges: number;
  graphChars: number;
  quoteChars: number;
  briefingChars: number;
}): { parts: OutboundCount[]; chars: number } {
  const parts: OutboundCount[] = [
    { part: "protocol", count: Math.max(0, input.protocolEvents), chars: Math.max(0, input.protocolChars) },
    { part: "aim", count: input.aim === "" ? 0 : 1, chars: input.aim.length },
    { part: "graph", count: Math.max(0, input.graphNodes) + Math.max(0, input.graphEdges), chars: Math.max(0, input.graphChars) },
    { part: "quote", count: input.quoteChars === 0 ? 0 : 1, chars: Math.max(0, input.quoteChars) },
    { part: "briefing", count: 1, chars: Math.max(0, input.briefingChars) },
  ];
  return { parts, chars: parts.reduce((sum, part) => sum + part.chars, 0) };
}

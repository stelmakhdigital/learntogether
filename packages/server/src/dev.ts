// Dev entry: the same server the desktop shell will embed, on a fixed port.
// Auth is off unless LTH_TOKEN is set, and a token you must paste into a URL
// every morning guards nothing but your mood. The bind address is open by
// default (LTH_HOST=127.0.0.1 narrows it again): the dev machine shows the app
// on the phone and on the second browser at the LAN address, which is the only
// way «the same build looks different» gets caught at all.
//
// .env (repo root, git-ignored) seeds what a fresh database lacks:
//   LTH_PROVIDER_BASE  the OpenAI-compatible endpoint (alias: LTH_MODEL_BASE)
//   LTH_MODEL          teacher model name
//   LTH_MODEL_CHEAP    evaluator model (optional; falls back to the teacher)
//   LTH_API_KEY        key for the local endpoint (written once, lives locally)
//   LTH_MODEL_KEY      accepted as a synonym of LTH_API_KEY
//   LTH_TOKEN          set it to turn access-token auth back on
import { existsSync, readFileSync } from "node:fs";
import { startServer } from "./index.ts";
import { getProvider, setProvider } from "@lth/data";
import { openaiCompatible } from "@lth/models";

// Minimal .env: KEY=VALUE lines, comments with #, real environment wins over
// the file. Not a dotenv library — twenty lines that cannot surprise you.
function loadDotEnv(file = ".env"): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0 || line.trimStart().startsWith("#")) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (value !== "" && process.env[key] === undefined) process.env[key] = value;
  }
}
loadDotEnv();

const port = Number(process.env.LTH_PORT ?? 8789);
const modelBase = process.env.LTH_PROVIDER_BASE ?? process.env.LTH_MODEL_BASE;
const modelName = process.env.LTH_MODEL;
const modelKey = process.env.LTH_API_KEY ?? process.env.LTH_MODEL_KEY;

const server = startServer({
  dbFile: process.env.LTH_DB ?? "data/app.db",
  ...(process.env.LTH_MIGRATIONS === undefined ? {} : { migrations: process.env.LTH_MIGRATIONS }),
  ...(process.env.LTH_UI_DIST === undefined ? {} : { uiDist: process.env.LTH_UI_DIST }),
  token: process.env.LTH_TOKEN ?? null,
  // Real teacher for the dev run: local OpenAI-compatible endpoint by env.
  ...(modelBase !== undefined && modelName !== undefined
    ? {
        transport: openaiCompatible({
          baseUrl: modelBase,
          model: modelName,
          ...(modelKey === undefined ? {} : { apiKey: modelKey }),
        }),
      }
    : {}),
  log: true,
});

// The env is the standing source for what the database lacks: a fresh DB
// wakes up configured, and empty fields (a key written into .env later) get
// filled on the next start. Fields the DB already carries are never trampled —
// the settings screen stays the override.
function syncProviderFromEnv(): void {
  if (modelBase === undefined || modelName === undefined) return;
  const current = getProvider(server.db);
  if (current === null) {
    setProvider(server.db, {
      base: modelBase,
      model: modelName,
      cheap: process.env.LTH_MODEL_CHEAP ?? "",
      apiKey: modelKey ?? "",
      priceIn: 0,
      priceOut: 0,
    });
    console.log(`LTH_SEED provider ${modelBase} model=${modelName}`);
    return;
  }
  const next = {
    ...current,
    ...(current.apiKey === "" && modelKey !== undefined ? { apiKey: modelKey } : {}),
    ...(current.cheap === "" && process.env.LTH_MODEL_CHEAP ? { cheap: process.env.LTH_MODEL_CHEAP } : {}),
  };
  if (next.apiKey !== current.apiKey || next.cheap !== current.cheap) {
    setProvider(server.db, next);
    console.log("LTH_SEED filled empty provider fields from env");
  }
}
syncProviderFromEnv();

const host = process.env.LTH_HOST ?? "0.0.0.0";
await server.app.listen({ host, port });
console.log(`LTH_READY http://${host}:${port} token=${server.token === "" ? "off" : server.token}`);

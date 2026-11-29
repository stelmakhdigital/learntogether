import { layoutGraph, migrate, openDb } from "@lth/data";
import { configFromEnv, describeModel, openAiCompatible, type ModelConfig, type Transport } from "@lth/models";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { isLoopback, serverConfigFromEnv } from "./config.ts";

const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
const config = serverConfigFromEnv(process.env, { rootDir });

const db = openDb(config.dbFile);
const report = migrate(db, { dir: config.migrationsDir, file: config.dbFile });
// Nodes born before the layout are invisible to the window until laid out —
// and the documented path IS this file (pnpm dev:server), so the backfill
// lives here, not only in the CLI. Idempotent: repeat = placed 0.
const layout = layoutGraph(db);

let model: ReturnType<typeof describeModel> | null = null;
let transport: (() => Transport) | null = null;
try {
  const modelConfig: ModelConfig = configFromEnv(process.env);
  model = describeModel(modelConfig);
  transport = () => openAiCompatible(modelConfig);
} catch {
  model = null;
}

const app = buildApp({
  db,
  token: config.token,
  uiDist: config.uiDist,
  ...(model === null ? {} : { modelInfo: () => model! }),
  ...(transport === null ? {} : { transport }),
});

await app.listen({ host: config.host, port: config.port });

// The desktop shell waits for this line; keep it on one line and parseable.
console.log(`LTH_READY url=http://${config.host}:${config.port} token=${config.token}`);
console.log(`база: ${config.dbFile}${report.applied.length > 0 ? ` (применено: ${report.applied.join(", ")})` : ""}`);
console.log(
  model === null
    ? "модель: не настроена (задай LLM_BASE_URL и LLM_MODEL)"
    : `модель: ${model.model} @ ${model.endpoint}${model.keyPresent ? ", ключ задан" : ", ключ не нужен"}`,
);
console.log(`токен доступа: ${config.token}${config.generatedToken ? " — создан при запуске" : ""}`);
if (layout.placed > 0) console.log(`раскладка: расставлено ${layout.placed}, занято ${layout.kept}`);
if (!isLoopback(config.host)) {
  console.log("внимание: адрес не петлевой — доступ к урокам открыт всей локальной сети открытым текстом");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => db.close()).then(() => process.exit(0));
  });
}

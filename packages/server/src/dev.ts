// Dev entry: the same server the desktop shell will embed, on a fixed port.
// LTH_TOKEN is deliberate here — development convenience, never a release path.
import { startServer } from "./index.ts";
import { openaiCompatible } from "@lth/models";

const port = Number(process.env.LTH_PORT ?? 8787);
const modelBase = process.env.LTH_MODEL_BASE;
const modelName = process.env.LTH_MODEL;
const server = startServer({
  dbFile: process.env.LTH_DB ?? "data/app.db",
  ...(process.env.LTH_MIGRATIONS === undefined ? {} : { migrations: process.env.LTH_MIGRATIONS }),
  ...(process.env.LTH_UI_DIST === undefined ? {} : { uiDist: process.env.LTH_UI_DIST }),
  token: process.env.LTH_TOKEN ?? "dev-token",
  // Real teacher for the dev run: local OpenAI-compatible endpoint by env.
  ...(modelBase !== undefined && modelName !== undefined
    ? {
        transport: openaiCompatible({
          baseUrl: modelBase,
          model: modelName,
          ...(process.env.LTH_MODEL_KEY === undefined ? {} : { apiKey: process.env.LTH_MODEL_KEY }),
        }),
      }
    : {}),
  log: true,
});
await server.app.listen({ host: "127.0.0.1", port });
console.log(`LTH_READY http://127.0.0.1:${port} token=${server.token}`);

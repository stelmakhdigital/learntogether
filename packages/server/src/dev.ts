// Dev entry: the same server the desktop shell will embed, on a fixed port.
// LTH_TOKEN is deliberate here — development convenience, never a release path.
import { startServer } from "./index.ts";

const port = Number(process.env.LTH_PORT ?? 8787);
const server = startServer({
  dbFile: process.env.LTH_DB ?? "data/app.db",
  ...(process.env.LTH_UI_DIST === undefined ? {} : { uiDist: process.env.LTH_UI_DIST }),
  token: process.env.LTH_TOKEN ?? "dev-token",
  log: true,
});
await server.app.listen({ host: "127.0.0.1", port });
console.log(`LTH_READY http://127.0.0.1:${port} token=${server.token}`);

import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

export type ServerConfig = {
  host: string;
  port: number;
  dbFile: string;
  migrationsDir: string;
  uiDist: string;
  /** Required for every /api call. Printed once at startup, never stored in the UI. */
  token: string;
  /** True when we invented the token: the caller should show it once. */
  generatedToken: boolean;
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

export function serverConfigFromEnv(
  env: Record<string, string | undefined>,
  paths: { rootDir: string },
): ServerConfig {
  const host = env.LTH_HOST?.trim() || "127.0.0.1";
  const rawPort = env.LTH_PORT?.trim() || "8787";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`LTH_PORT ждёт число порта 1..65535, а не ${rawPort}`);
  }
  if (!isIP(host) && !LOOPBACK.has(host)) {
    throw new Error(`LTH_HOST ждёт адрес вида 127.0.0.1 или 0.0.0.0, а не ${host}`);
  }

  const token = env.LTH_TOKEN?.trim() ?? "";
  if (token !== "" && !/^[!-~]+$/.test(token)) {
    throw new Error(
      `LTH_TOKEN должен быть из ASCII без пробелов: заголовок Authorization не перевозит кириллицу, и сервер отверг бы свои же запросы`,
    );
  }
  if (token === "" && !LOOPBACK.has(host)) {
    throw new Error(
      `сервер слушает ${host}, то есть не только машину: задай LTH_TOKEN, иначе доступ к урокам открыт всей сети`,
    );
  }

  const dataDir = env.LTH_DATA_DIR?.trim() || `${paths.rootDir}/data`;
  return {
    host,
    port,
    dbFile: env.LTH_DB?.trim() || `${dataDir}/app.db`,
    migrationsDir: `${paths.rootDir}/packages/data/migrations`,
    uiDist: env.LTH_UI_DIST?.trim() || `${paths.rootDir}/apps/ui/dist`,
    token: token === "" ? randomUUID() : token,
    generatedToken: token === "",
  };
}

export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host);
}

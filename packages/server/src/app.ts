import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSession, getSession, listSessions, type Db } from "@lth/data";

export type ModelInfo = { endpoint: string; model: string; keyPresent: boolean };

export type AppOptions = {
  db: Db;
  token: string;
  uiDist: string;
  /** Endpoint facts for the honesty screen; null when no model is configured. */
  modelInfo?: () => ModelInfo | null;
  logger?: boolean;
};

function tokenMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function uiIsBuilt(uiDist: string): boolean {
  return existsSync(join(uiDist, "index.html"));
}

/**
 * Placeholder the built interface waits in so it learns the access token from
 * the server that serves it, instead of guessing a port. `<` is escaped so a
 * token can never close the script tag it is written into.
 */
export const CONFIG_MARKER = "__LTH_CONFIG__";

export function configScript(token: string): string {
  return JSON.stringify({ token, api: "" }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

/**
 * The HTTP surface: lessons over /api (token required), the built interface
 * everywhere else. A missing build is said out loud instead of serving a blank
 * page, and an unknown /api path stays JSON instead of answering HTML.
 */
export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const built = uiIsBuilt(options.uiDist);
  const page = built ? readFileSync(join(options.uiDist, "index.html"), "utf8") : null;

  if (page !== null && !page.includes(CONFIG_MARKER)) {
    console.error(
      `собранная страница не ждёт конфигурации: в ${options.uiDist}/index.html нет метки ${CONFIG_MARKER} — токен не передастся, пересобери pnpm build:ui`,
    );
  }

  const html = (): string => (page ?? "").replaceAll(CONFIG_MARKER, configScript(options.token));

  app.get("/healthz", () => ({ ok: true }));

  app.register(
    async (api) => {
      api.addHook("preHandler", async (req, reply) => {
        const header = req.headers.authorization ?? "";
        const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
        if (given === "" || !tokenMatches(given, options.token)) {
          await reply.code(401).send({ error: "нужен токен доступа: Authorization: Bearer ..." });
        }
      });

      api.get("/sessions", async () => ({ sessions: listSessions(options.db) }));

      api.post("/sessions", async (req, reply) => {
        const body = req.body as { title?: unknown } | null;
        const title = typeof body?.title === "string" ? body.title : "";
        if (title.trim() === "") {
          return reply.code(400).send({ error: "уроку нужно название" });
        }
        try {
          return reply.code(201).send({ session: createSession(options.db, { title }) });
        } catch (error) {
          return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
        }
      });

      api.get("/sessions/:id", async (req, reply) => {
        const { id } = req.params as { id: string };
        const session = getSession(options.db, id);
        if (!session) return reply.code(404).send({ error: `урока ${id} нет` });
        return { session };
      });

      api.get("/model", async () => {
        const info = options.modelInfo?.() ?? null;
        return info ? { configured: true, ...info } : { configured: false };
      });
    },
    { prefix: "/api" },
  );

  if (built) {
    // The page itself is served by us so the token gets in; hashed assets go
    // through the static route, which knows content types and caching.
    app.get("/", async (_request, reply) => reply.type("text/html; charset=utf-8").send(html()));
    app.register(fastifyStatic, { root: options.uiDist, index: false, wildcard: false });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.method === "GET" && !req.url.startsWith("/api/")) {
      if (built) return reply.type("text/html; charset=utf-8").send(html());
      return reply.code(404).type("text/plain; charset=utf-8").send("интерфейс не собран: pnpm build:ui");
    }
    return reply.code(404).send({ error: "не найдено" });
  });

  return app;
}

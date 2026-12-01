import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import { appendEvent, freshSession, listEvents, migrate, openDb, tailSeq, type Db } from "@lth/data";
import { fileURLToPath } from "node:url";
import { resolve as pathResolve } from "node:path";
import { randomBytes } from "node:crypto";

export type ServerOptions = {
  /** Where the base lives; ":memory:" for tests. */
  dbFile: string;
  /** Static UI build to serve; absent while developing against the vite dev server. */
  uiDist?: string;
  /** Access token required on every /v1 call; generated when omitted. */
  token?: string;
  log?: boolean;
};

export type RunningServer = {
  app: FastifyInstance;
  db: Db;
  token: string;
  /** Bind only to loopback; the app never opens itself to the network. */
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
};

const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

export function startServer(options: ServerOptions): RunningServer {
  const db = openDb(options.dbFile);
  migrate(db, MIGRATIONS, options.dbFile);
  const token = options.token ?? randomBytes(24).toString("base64url");

  const app = Fastify({ logger: options.log ?? false });
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/v1/")) return;
    if (request.headers.authorization !== `Bearer ${token}`) {
      await reply.code(401).send({ error: "нужен токен доступа" });
    }
  });

  app.get("/health", () => ({ ok: true }));

  if (options.uiDist !== undefined) {
    // Fastify defers plugin registration until listen: sync call, async effect.
    app.register(fastifyStatic, { root: pathResolve(options.uiDist) });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/v1/")) {
        void reply.code(404).send({ error: "нет такого маршрута" });
        return;
      }
      void reply.sendFile("index.html");
    });
  }

  app.post("/v1/sessions", async (request, reply) => {
    const body = request.body as { title?: unknown } | null;
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (title === "") {
      return await reply.code(400).send({ error: "название не может быть пустым" });
    }
    const session = freshSession(db, title.slice(0, 200));
    return await reply.code(201).send(session);
  });

  app.get("/v1/sessions", () =>
    db.prepare("select id, title, created_at from session order by created_at desc").all(),
  );

  app.get<{ Params: { id: string }; Querystring: { afterSeq?: string } }>(
    "/v1/sessions/:id/events",
    async (request, reply) => {
      const known = db.prepare("select id from session where id = ?").get(request.params.id);
      if (!known) return await reply.code(404).send({ error: "сессии нет" });
      const afterSeq = Number(request.query.afterSeq) || 0;
      return { events: listEvents(db, request.params.id, { afterSeq }), tail: tailSeq(db, request.params.id) };
    },
  );

  app.post<{ Params: { id: string } }>("/v1/sessions/:id/say", async (request, reply) => {
    const known = db.prepare("select id from session where id = ?").get(request.params.id);
    if (!known) return await reply.code(404).send({ error: "сессии нет" });
    const body = request.body as { text?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (text === "") return await reply.code(400).send({ error: "пустое сообщение" });
    const event = appendEvent(db, {
      sessionId: request.params.id,
      type: "say",
      actor: "learner",
      payload: { text: text.slice(0, 20_000) },
    });
    return await reply.code(201).send({ seq: event.seq });
  });

  return {
    app,
    db,
    token,
    listen: async () => {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const url = new URL(address);
      return { port: Number(url.port) };
    },
    close: async () => {
      await app.close();
      db.close();
    },
  };
}

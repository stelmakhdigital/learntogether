import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSession, getSession, listEvents, listSessions, type Db } from "@lth/data";
import type { Transport } from "@lth/models";
import { ANSWER_TEXT_LIMIT, learnerSays, lessonJournal, SAY_LIMIT, submitAnswer, teacherTurn } from "./teach/lesson.ts";

export type ModelInfo = { endpoint: string; model: string; keyPresent: boolean };

export type AppOptions = {
  db: Db;
  token: string;
  uiDist: string;
  /** Endpoint facts for the honesty screen; null when no model is configured. */
  modelInfo?: () => ModelInfo | null;
  /** Built on demand, so one dead configuration does not take the app down. */
  transport?: () => Transport;
  logger?: boolean;
};

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Does the client prefer an SSE turn over a plain JSON one? `text/event-stream`
 * only wins when it is acceptable AND preferred: higher q, or listed before
 * `application/json` at equal q. A bare wildcard (browser default) stays JSON,
 * and so does `application/json, text/event-stream` — so a client asking for
 * both is not silently redirected into a stream it may not read.
 */
export function prefersStream(accept: string): boolean {
  type Entry = { weight: number; order: number };
  let sse: Entry | null = null;
  let json: Entry | null = null;
  const entries = accept.split(",").map((part, order) => {
    const [type = "", ...params] = part.trim().split(";");
    const q = params.find((param) => param.trim().startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.trim().slice(2)) || 0;
    return { type: type.trim().toLowerCase(), weight, order };
  });
  for (const entry of entries) {
    if (entry.type === "text/event-stream" && sse === null) sse = { weight: entry.weight, order: entry.order };
    if (entry.type === "application/json" && json === null) json = { weight: entry.weight, order: entry.order };
  }
  // Only an explicit text/event-stream asks for a stream; a wildcard or
  // anything else means the old JSON answer (compat). When both are named,
  // higher q wins, then the earlier listing.
  if (sse === null) return false;
  if (json === null) return sse.weight > 0;
  if (sse.weight !== json.weight) return sse.weight > json.weight;
  return sse.order < json.order;
}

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
  // One teacher turn per lesson at a time. A request that slipped past the
  // client's guard (a second tab, a scripted caller) is refused by name —
  // two turns weaving one transcript would corrupt the lesson, not merely race.
  const inFlightTurns = new Set<string>();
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

      const noLesson = (id: string) => ({ error: `урока ${id} нет` });

      // One turn of the teacher. A transport failure leaves whatever the turn had
      // already written (the journal is append-only) and says so: nothing is undone
      // and nothing is pretended, the next turn simply starts from what is there.
      api.post("/sessions/:id/turn", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(options.db, id)) return reply.code(404).send(noLesson(id));
        if (!options.transport) {
          return reply
            .code(503)
            .send({ error: "модель не настроена: урок некому вести (задай LLM_BASE_URL и LLM_MODEL)", code: "model_not_configured" });
        }

        // Plain POST stays exactly as it was: one JSON answer at the end.
        if (inFlightTurns.has(id)) {
          return reply.code(409).send({ error: "ход учителя уже идёт: дождись его конца", code: "turn_in_progress" });
        }
        inFlightTurns.add(id);
        if (!prefersStream(String(req.headers.accept ?? ""))) {
          try {
            return { turn: await teacherTurn(options.db, { sessionId: id, transport: options.transport() }) };
          } catch (error) {
            return reply.code(502).send({ error: `учитель не ответил: ${reason(error)}`, code: "teacher_failed" });
          } finally {
            inFlightTurns.delete(id);
          }
        }

        // SSE: deltas and tool outcomes as they happen. Closing the connection
        // is a stop: the model call is aborted and the lesson events record
        // what was heard (docs/tool-contracts). The answer ending normally also
        // closes the socket — by then the turn is already recorded, so nothing
        // is lost either way.
        // The watcher is the response socket: when the learner's client goes
        // away, it closes — req.raw "close" only marks the body having been
        // read and would say nothing about the client leaving mid-turn.
        const controller = new AbortController();
        reply.hijack();
        const raw = reply.raw;
        raw.on("close", () => controller.abort());
        raw.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const send = (event: string, data: unknown): void => {
          if (raw.writableEnded || !raw.writable) return;
          raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        try {
          const turn = await teacherTurn(options.db, {
            sessionId: id,
            transport: options.transport(),
            signal: controller.signal,
            onEvent: (event) => {
              if (event.kind === "delta") send("delta", { text: event.text });
              if (event.kind === "tool") send("tool", { name: event.name, ok: event.ok, code: event.code });
            },
          });
          send("done", {
            text: turn.text,
            calls: turn.calls,
            usage: turn.usage,
            stopped: turn.stopped,
            limit: turn.limit,
            noise: turn.noise,
          });
        } catch (error) {
          send("error", { error: `учитель не ответил: ${reason(error)}`, code: "teacher_failed" });
        } finally {
          inFlightTurns.delete(id);
        }
        raw.end();
      });

      // The learner's answer. There is no route by which a model answers for them.
      api.post("/sessions/:id/answer", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(options.db, id)) return reply.code(404).send(noLesson(id));

        const body = (req.body ?? {}) as Record<string, unknown>;
        const confidence = body.confidence;
        if (typeof confidence !== "number" || !Number.isInteger(confidence) || confidence < 0 || confidence > 100) {
          return reply.code(400).send({ error: "нужна уверенность целым числом от 0 до 100" });
        }
        const chosen = body.chosen;
        const text = body.text;
        const reasoning = body.reasoning;
        if (chosen !== undefined && (typeof chosen !== "number" || !Number.isInteger(chosen) || chosen < 0)) {
          return reply.code(400).send({ error: "номер варианта — целое число не меньше нуля" });
        }
        if (text !== undefined && typeof text !== "string") {
          return reply.code(400).send({ error: "ответ — строка" });
        }
        if (reasoning !== undefined && typeof reasoning !== "string") {
          return reply.code(400).send({ error: "рассуждение — строка" });
        }
        // The same ceiling as /say, named in the refusal (N1): the screen shows
        // the server's limit instead of trimming the learner mid-sentence.
        if (
          (typeof text === "string" && text.length > ANSWER_TEXT_LIMIT) ||
          (typeof reasoning === "string" && reasoning.length > ANSWER_TEXT_LIMIT)
        ) {
          return reply
            .code(413)
            .send({ error: `ответ длиннее ${ANSWER_TEXT_LIMIT} знаков`, code: "answer_too_long", limit: ANSWER_TEXT_LIMIT });
        }

        const answer = await submitAnswer(options.db, {
          sessionId: id,
          confidence,
          ...(body.unknown === true ? { unknown: true } : {}),
          ...(typeof chosen === "number" ? { chosen } : {}),
          ...(typeof text === "string" ? { text } : {}),
          ...(typeof reasoning === "string" ? { reasoning } : {}),
          ...(options.transport ? { transport: options.transport() } : {}),
        });

        if ("ok" in answer && answer.ok === false) {
          const status =
            answer.code.startsWith("answer_")
              ? 400
              : answer.code === "judge_unavailable"
                ? 503
                : answer.code === "judge_failed"
                  ? 502
                  : 409;
          return reply.code(status).send({ error: answer.hint, code: answer.code });
        }
        return { answer };
      });

      // Free speech of the learner: a record of what they said, never a verdict.
      api.post("/sessions/:id/say", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(options.db, id)) return reply.code(404).send(noLesson(id));
        const body = (req.body ?? {}) as Record<string, unknown>;
        if (typeof body.text !== "string") return reply.code(400).send({ error: "реплика — строка", code: "bad_text" });
        try {
          return reply.code(201).send({ said: learnerSays(options.db, { sessionId: id, text: body.text }) });
        } catch (error) {
          const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "say_failed";
          return reply.code(code === "say_too_long" ? 413 : 400).send({ error: reason(error), code, limit: SAY_LIMIT });
        }
      });

      api.get("/sessions/:id/journal", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(options.db, id)) return reply.code(404).send(noLesson(id));
        const limit = Number((req.query as { limit?: string }).limit ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          return reply.code(400).send({ error: "limit — целое число от 1 до 500" });
        }
        return { journal: lessonJournal(options.db, id, limit) };
      });

      // The transcript the feed reads, oldest first. The repos write these
      // payloads and never put a check key or a reference into them (M-04);
      // the events test below pins that, so a future payload cannot leak one.
      api.get("/sessions/:id/events", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(options.db, id)) return reply.code(404).send(noLesson(id));
        const query = req.query as { limit?: string; after_seq?: string };
        const limit = Number(query.limit ?? 50);
        const afterSeq = Number(query.after_seq ?? 0);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          return reply.code(400).send({ error: "limit — целое число от 1 до 500" });
        }
        if (!Number.isInteger(afterSeq) || afterSeq < 0) {
          return reply.code(400).send({ error: "after_seq — целое число не меньше нуля" });
        }
        return { events: listEvents(options.db, id, { limit, afterSeq }) };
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

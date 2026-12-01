// The HTTP surface of a lesson, as one plugin: every /api route hangs off a
// scoped instance here, with its auth hook and its per-lesson turn lock.
// app.ts keeps the assembly (what is built, what is served) and the UI.
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createSession, getSession, listEvents, listSessions, moveSubtree, nodeScreen, QUEUE_LIMIT, reviewQueue, searchClaims, windowOf, type Db } from "@lth/data";
import { MODEL_FIELD_LIMITS } from "@lth/domain";
import type { Transport } from "@lth/models";
import type { ModelInfo } from "../app.ts";
import { ANSWER_TEXT_LIMIT, learnerSays, lessonJournal, SAY_LIMIT, submitAnswer, teacherTurn } from "../teach/lesson.ts";

export type ApiDeps = {
  db: Db;
  token: string;
  /** Endpoint facts for the honesty screen; null when no model is configured. */
  modelInfo?: () => ModelInfo | null;
  /** Built on demand, so one dead configuration does not take the app down. */
  transport?: () => Transport;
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

export function registerApiRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // One teacher turn per lesson at a time. A request that slipped past the
  // client's guard (a second tab, a scripted caller) is refused by name —
  // two turns weaving one transcript would corrupt the lesson, not merely race.
  const inFlightTurns = new Set<string>();
  // Grading an explain answer costs a model call; a double click while the
  // first verdict is on its way would pay twice for one check.
  const inFlightAnswers = new Set<string>();

  app.register(
    async (api) => {
      api.addHook("preHandler", async (req, reply) => {
        const header = req.headers.authorization ?? "";
        const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
        if (given === "" || !tokenMatches(given, deps.token)) {
          await reply.code(401).send({ error: "нужен токен доступа: Authorization: Bearer ..." });
        }
      });

      api.get("/sessions", async () => ({ sessions: listSessions(deps.db) }));

      // Map window (Stage 3, piece 3a): a viewport read over claim_pos(x,y).
      // Deterministic order — the same box answers the same list every time.
      api.get("/graph/window", async (req, reply) => {
        const q = (req.query ?? {}) as Record<string, unknown>;
        const nums = ["x0", "y0", "x1", "y1"].map((k) => Number(q[k]));
        if (nums.some((n) => !Number.isFinite(n)) || nums[2]! <= nums[0]! || nums[3]! <= nums[1]!) {
          return reply.code(400).send({ error: "нужен окно-прямоугольник: x0 < x1 и y0 < y1", code: "bad_box" });
        }
        const asked = Number(q.limit ?? 300);
        const limit = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, 500) : 300;
        // A cut list says so: 3b must not read «limit» as «all».
        return windowOf(deps.db, { x0: nums[0]!, y0: nums[1]!, x1: nums[2]!, y1: nums[3]! }, limit);
      });

      // The node screen reads this: what holds the node, what leans on it,
      // what an open contradiction puts it against, and the lesson it was born in.
      api.get("/graph/node/:id", async (req, reply) => {
        const { id } = req.params as { id: string };
        const node = nodeScreen(deps.db, id);
        if (node === null) return reply.code(404).send({ error: `узла ${id} нет`, code: "claim_missing" });
        return { node };
      });

      // Drag: one node to a new place, its support-subtree follows by the same
      // delta — in a single transaction (263 ms of autocommit per subtree is a
      // drag that drops frames; 5 ms does not).
      api.patch("/graph/node/:id/position", async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = (req.body ?? {}) as { x?: unknown; y?: unknown };
        // A map that accepts 1e308 ends with x=-Infinity and a node that no
        // layout will ever place again.
        if (
          typeof body.x !== "number" || typeof body.y !== "number" ||
          !Number.isFinite(body.x) || !Number.isFinite(body.y) ||
          Math.abs(body.x) > 1e7 || Math.abs(body.y) > 1e7
        ) {
          return reply.code(400).send({ error: "позиция — числа x и y в пределах карты", code: "bad_position" });
        }
        const moved = moveSubtree(deps.db, id, body.x, body.y);
        if (moved === "unplaced") {
          return reply.code(409).send({ error: "узел ещё не расставлен: раскладка произойдёт при запуске", code: "claim_not_placed" });
        }
        if (moved === null) return reply.code(404).send({ error: `узла ${id} нет`, code: "claim_missing" });
        return { moved: moved.moved, delta: moved.delta };
      });

      // Graph search (Stage 3, piece 2). The words are the learner's; the hit list
      // is id/text/group/layer/lesson — coordinates belong to the map, not to
      // anyone. The lesson id is kept: the map screen links a hit back to it.
      // Search is global on purpose — the app has one access token (multi-user
      // scoping is a known backlog item).
      api.get("/search", async (req, reply) => {
        const query = (req.query ?? {}) as { q?: unknown; limit?: unknown };
        if (typeof query.q !== "string" || query.q.trim() === "") {
          return reply.code(400).send({ error: "поисковому запросу нужны слова", code: "empty_query" });
        }
        const asked = typeof query.limit === "number" ? query.limit : Number(query.limit ?? 20);
        const limit = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, 20) : 20;
        return { results: searchClaims(deps.db, query.q.slice(0, MODEL_FIELD_LIMITS.q), limit) };
      });

      // The review queue (Stage 4, piece 2): what is due, what stands under a
      // doubt, what rides along the support chain. The clock is the server's,
      // never the caller's — a queue that obeys an `?at=` from the screen would
      // let a stale tab invent due dates. `at` in the answer names the moment
      // the queue was read, so the screen can say how fresh the list is.
      api.get("/reviews/due", async (req, reply) => {
        const query = (req.query ?? {}) as { limit?: unknown };
        const asked = Number(query.limit ?? 10);
        if (!Number.isInteger(asked) || asked < 1 || asked > QUEUE_LIMIT) {
          return reply.code(400).send({ error: `limit — целое число от 1 до ${QUEUE_LIMIT}`, code: "bad_limit" });
        }
        const now = new Date();
        // `skipped` — строки, которым очередь не могла назвать причину (нет срока
        // или он не читается). Молчать об этом нельзя: экран показывает, что
        // часть графа до неё не доехала, а не делает вид, что её нет.
        const { reviews, skipped } = reviewQueue(deps.db, now, asked);
        return { at: now.toISOString(), limit: asked, reviews, skipped };
      });

      api.post("/sessions", async (req, reply) => {
        const body = req.body as { title?: unknown } | null;
        const title = typeof body?.title === "string" ? body.title : "";
        if (title.trim() === "") {
          return reply.code(400).send({ error: "уроку нужно название" });
        }
        try {
          return reply.code(201).send({ session: createSession(deps.db, { title }) });
        } catch (error) {
          return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
        }
      });

      api.get("/sessions/:id", async (req, reply) => {
        const { id } = req.params as { id: string };
        const session = getSession(deps.db, id);
        if (!session) return reply.code(404).send({ error: `урока ${id} нет` });
        return { session };
      });

      const noLesson = (id: string) => ({ error: `урока ${id} нет` });

      // One turn of the teacher. A transport failure leaves whatever the turn had
      // already written (the journal is append-only) and says so: nothing is undone
      // and nothing is pretended, the next turn simply starts from what is there.
      api.post("/sessions/:id/turn", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(deps.db, id)) return reply.code(404).send(noLesson(id));
        if (!deps.transport) {
          return reply
            .code(503)
            .send({ error: "модель не настроена: урок некому вести (задай LLM_BASE_URL и LLM_MODEL)", code: "model_not_configured" });
        }

        // Plain POST stays exactly as it was: one JSON answer at the end.
        if (inFlightTurns.has(id)) {
          return reply.code(409).send({ error: "ход учителя уже идёт: дождись его конца", code: "turn_in_progress" });
        }
        inFlightTurns.add(id);
        // One try around every path after the add: if hijack or writeHead throws,
        // the lock still comes off — a lesson cannot be bricked by one bad socket.
        try {
          if (!prefersStream(String(req.headers.accept ?? ""))) {
            try {
              return { turn: await teacherTurn(deps.db, { sessionId: id, transport: deps.transport() }) };
            } catch (error) {
              return reply.code(502).send({ error: `учитель не ответил: ${reason(error)}`, code: "teacher_failed" });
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
            const turn = await teacherTurn(deps.db, {
              sessionId: id,
              transport: deps.transport(),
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
          }
          raw.end();
        } finally {
          inFlightTurns.delete(id);
        }
      });

      // The learner's answer. There is no route by which a model answers for them.
      api.post("/sessions/:id/answer", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(deps.db, id)) return reply.code(404).send(noLesson(id));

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

        if (inFlightAnswers.has(id)) {
          return reply.code(409).send({ error: "ответ уже оценивается: дождись вердикта", code: "answer_in_progress" });
        }
        inFlightAnswers.add(id);
        let answer;
        try {
          answer = await submitAnswer(deps.db, {
            sessionId: id,
            confidence,
            ...(body.unknown === true ? { unknown: true } : {}),
            ...(typeof chosen === "number" ? { chosen } : {}),
            ...(typeof text === "string" ? { text } : {}),
            ...(typeof reasoning === "string" ? { reasoning } : {}),
            ...(deps.transport ? { transport: deps.transport() } : {}),
          });
        } finally {
          inFlightAnswers.delete(id);
        }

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
        if (!getSession(deps.db, id)) return reply.code(404).send(noLesson(id));
        const body = (req.body ?? {}) as Record<string, unknown>;
        if (typeof body.text !== "string") return reply.code(400).send({ error: "реплика — строка", code: "bad_text" });
        try {
          return reply.code(201).send({ said: learnerSays(deps.db, { sessionId: id, text: body.text }) });
        } catch (error) {
          const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "say_failed";
          return reply.code(code === "say_too_long" ? 413 : 400).send({ error: reason(error), code, limit: SAY_LIMIT });
        }
      });

      api.get("/sessions/:id/journal", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(deps.db, id)) return reply.code(404).send(noLesson(id));
        const limit = Number((req.query as { limit?: string }).limit ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          return reply.code(400).send({ error: "limit — целое число от 1 до 500" });
        }
        return { journal: lessonJournal(deps.db, id, limit) };
      });

      // The transcript the feed reads, oldest first. The repos write these
      // payloads and never put a check key or a reference into them (M-04);
      // the events test below pins that, so a future payload cannot leak one.
      api.get("/sessions/:id/events", async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!getSession(deps.db, id)) return reply.code(404).send(noLesson(id));
        const query = req.query as { limit?: string; after_seq?: string };
        const limit = Number(query.limit ?? 50);
        const afterSeq = Number(query.after_seq ?? 0);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          return reply.code(400).send({ error: "limit — целое число от 1 до 500" });
        }
        if (!Number.isInteger(afterSeq) || afterSeq < 0) {
          return reply.code(400).send({ error: "after_seq — целое число не меньше нуля" });
        }
        return { events: listEvents(deps.db, id, { limit, afterSeq }) };
      });

      api.get("/model", async () => {
        const info = deps.modelInfo?.() ?? null;
        return info ? { configured: true, ...info } : { configured: false };
      });
    },
    { prefix: "/api" },
  );
}

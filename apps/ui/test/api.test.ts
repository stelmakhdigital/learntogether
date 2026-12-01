import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createSession,
  endpointOf,
  failureText,
  getEvents,
  getJournal,
  failureFromError,
  failureFromResponse,
  isFailure,
  listSessions,
  readConfig,
  sayToTeacher,
  type ApiConfig,
} from "../src/api.ts";
import { translate } from "../src/i18n.ts";

const ru = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate("ru", key, params);
const en = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate("en", key, params);

test("the injected config is read once, and an empty token counts as none", () => {
  globalThis.__LTH__ = undefined;
  assert.deepEqual(readConfig(), { token: null, base: "" });

  globalThis.__LTH__ = { token: "токен", api: "http://127.0.0.1:8787" };
  assert.deepEqual(readConfig(), { token: "токен", base: "http://127.0.0.1:8787" });

  globalThis.__LTH__ = { token: "" };
  assert.equal(readConfig().token, null);
  globalThis.__LTH__ = undefined;
});

test("the address we blame for a failure is the one we called", () => {
  assert.equal(endpointOf({ token: null, base: "http://127.0.0.1:8787" }), "http://127.0.0.1:8787");
  assert.equal(endpointOf({ token: null, base: "" }), "");
});

test("http failures are described by status, not by a bare code", () => {
  const denied = failureFromResponse(401, "нет доступа");
  assert.deepEqual({ kind: denied.kind, key: denied.key }, { kind: "notoken", key: "api.notoken.refused" });
  assert.equal(failureText(denied, ru), "Сервер не признал токен доступа");
  assert.equal(failureFromResponse(403, "").kind, "notoken");

  const http = failureFromResponse(500, "  база\nзабитая   ");
  assert.equal(http.kind, "http");
  assert.deepEqual({ key: http.key, params: http.params }, { key: "api.http.detail", params: { status: 500, detail: "база забитая" } });
  assert.equal(failureText(http, ru), "Сервер ответил 500: база забитая");
  // The frame around the server's words comes from the dictionary, not from
  // the module's strings; the words themselves stay the server's (ui.md).
  assert.equal((failureText(http, en) ?? "").startsWith("The server answered 500:"), true);

  const long = failureFromResponse(502, "д".repeat(400));
  assert.equal(((long.params?.detail as string) ?? "").length <= 200, true, "срез деталя живёт в параметре");
});

test("a network failure names the address instead of saying fetch failed", () => {
  const abort = failureFromError(new DOMException("stop", "AbortError"), "http://x:1");
  assert.deepEqual({ kind: abort.kind, key: abort.key }, { kind: "offline", key: "api.cancelled" });
  assert.equal(failureText(abort, ru), "Запрос отменён: http://x:1");
  const unreachable = failureFromError(new TypeError("Failed to fetch"), "http://x:1");
  assert.deepEqual({ kind: unreachable.kind, key: unreachable.key }, { kind: "offline", key: "server.offline" });
  assert.match(failureText(unreachable, ru) ?? "", /http:\/\/x:1/, "адрес назван");
  assert.equal(isFailure(abort), true);
  assert.equal(isFailure(new Error("нет")), false);
  assert.equal(isFailure(null), false);
});

test("without a token the interface does not knock on the door", async () => {
  const attempt = listSessions({ token: null, base: "http://127.0.0.1:1" });
  await assert.rejects(attempt, (error: unknown) => isFailure(error) && error.kind === "notoken");
});

test("a token the header cannot carry is named as such, not as a dead server", async () => {
  await assert.rejects(
    listSessions({ token: "дано", base: "http://127.0.0.1:1" }),
    (error: unknown) => isFailure(error) && error.kind === "notoken" && error.key === "api.notoken.ascii",
  );
  await assert.rejects(
    listSessions({ token: "no spaces allowed", base: "http://127.0.0.1:1" }),
    (error: unknown) => isFailure(error) && error.kind === "notoken",
  );
});

async function withStub(
  handle: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  run: (config: ApiConfig) => Promise<void>,
): Promise<void> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      seen.push(body);
      handle(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run({ token: "given-token", base });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("the token rides in the header and the answer is parsed", async () => {
  let header = "";
  await withStub(
    (req, res) => {
      header = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sessions: [{ id: "ses_1", title: "Тема", phase: "start", created_at: "2026-01-01T00:00:00.000Z" }] }));
    },
    async (config) => {
      const data = await listSessions(config);
      assert.equal(header, "Bearer given-token");
      assert.equal(data.sessions[0]?.title, "Тема");
    },
  );
});

test("creating a lesson sends the title as json", async () => {
  await withStub(
    (_req, res, body) => {
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ session: { id: "ses_2", title: JSON.parse(body).title, phase: "start", created_at: "x" } }));
    },
    async (config) => {
      const created = await createSession(config, "Кванты");
      assert.equal(created.session.title, "Кванты");
    },
  );
});

test("a server that answers with prose is reported as a broken answer", async () => {
  await withStub(
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<h1>прокси умер</h1>");
    },
    async (config) => {
      await assert.rejects(listSessions(config), (error: unknown) => isFailure(error) && error.kind === "parse");
    },
  );
});

test("a dead server is named as offline, not as an empty library", async () => {
  let port = 0;
  await withStub(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    },
    async (config) => {
      port = Number(new URL(config.base).port);
      await listSessions(config);
    },
  );

  await assert.rejects(
    listSessions({ token: "given-token", base: `http://127.0.0.1:${port}` }),
    (error: unknown) => isFailure(error) && error.kind === "offline" && error.message.includes(`127.0.0.1:${port}`),
  );
});

test("a json refusal is shown with the server's own words", () => {
  const refusal = failureFromResponse(413, JSON.stringify({ error: "реплика длиннее 4000 знаков", code: "say_too_long", limit: 4000 }));
  assert.equal(refusal.kind, "http");
  assert.equal(refusal.code, "say_too_long");
  // The server's sentence rides inside the interface's own frame, unchanged.
  assert.match(failureText(refusal, ru) ?? "", /реплика длиннее 4000 знаков/);
});

test("the feed calls the routes it is contracted to, with the token", async () => {
  const calls: string[] = [];
  await withStub(
    (req, res) => {
      calls.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url?.includes("/events")) {
        res.end(JSON.stringify({ events: [{ id: "evt_1", seq: 1, type: "say", actor: "learner", payload: { text: "привет" }, created_at: "x" }] }));
      } else if (req.url?.includes("/journal")) {
        res.end(JSON.stringify({ journal: { facts: ["Фаза: start."], calls: [], calls_total: 0, limit: 100, transcript_cap: 40, say_limit: 4000 } }));
      } else {
        res.end(JSON.stringify({ said: { seq: 2 } }));
      }
    },
    async (config) => {
      const events = await getEvents(config, "ses_1", 500);
      assert.deepEqual(events[0]?.payload, { text: "привет" });
      assert.deepEqual(events.map((event) => event.seq), [1]);

      const journal = await getJournal(config, "ses_1");
      assert.equal(journal.say_limit, 4000);
      assert.deepEqual(journal.facts, ["Фаза: start."]);

      const said = await sayToTeacher(config, "ses_1", "привет");
      assert.deepEqual(said, { seq: 2 });
    },
  );
  assert.deepEqual(calls, ["GET /api/sessions/ses_1/events?limit=500", "GET /api/sessions/ses_1/journal?limit=100", "POST /api/sessions/ses_1/say"]);
});

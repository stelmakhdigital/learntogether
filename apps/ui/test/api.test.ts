import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createSession,
  endpointOf,
  failureFromError,
  failureFromResponse,
  isFailure,
  listSessions,
  readConfig,
  type ApiConfig,
} from "../src/api.ts";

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
  assert.deepEqual({ kind: denied.kind, message: denied.message }, { kind: "notoken", message: "сервер не признал токен доступа" });
  assert.equal(failureFromResponse(403, "").kind, "notoken");

  const http = failureFromResponse(500, "  база\nзабитая   ");
  assert.equal(http.kind, "http");
  assert.equal(http.message, "сервер ответил 500: база забитая");

  const long = failureFromResponse(502, "д".repeat(400));
  assert.equal(long.message.length <= "сервер ответил 502: ".length + 200, true);
});

test("a network failure names the address instead of saying fetch failed", () => {
  const abort = failureFromError(new DOMException("stop", "AbortError"), "http://x:1");
  assert.deepEqual({ kind: abort.kind, message: abort.message }, { kind: "offline", message: "запрос отменён: http://x:1" });
  const unreachable = failureFromError(new TypeError("Failed to fetch"), "http://x:1");
  assert.deepEqual({ kind: unreachable.kind, message: unreachable.message }, {
    kind: "offline",
    message: "сервер не отвечает: http://x:1",
  });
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
    (error: unknown) => isFailure(error) && error.kind === "notoken" && /ASCII/.test(error.message),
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

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openDb, type Db } from "@lth/data";
import { buildApp, uiIsBuilt } from "../src/index.ts";

const TOKEN = "check-token-01";
const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

function db(): Db {
  const opened = openDb(":memory:");
  migrate(opened, { dir: MIGRATIONS, file: ":memory:" });
  return opened;
}

function appWith(options: { uiDist?: string; model?: { endpoint: string; model: string; keyPresent: boolean } } = {}) {
  return buildApp({
    db: db(),
    token: TOKEN,
    uiDist: options.uiDist ?? join(tmpdir(), "lth-нет-интерфейса"),
    ...(options.model ? { modelInfo: () => options.model! } : {}),
  });
}

function auth(): string {
  return `Bearer ${TOKEN}`;
}

test("health answers without a token, the API does not", async () => {
  const app = appWith();
  assert.equal((await app.inject("/healthz")).statusCode, 200);

  const calls = [undefined, "", "Bearer ", "Bearer чужой", "токен без схемы"];
  for (const header of calls) {
    const response = await app.inject({
      method: "GET",
      url: "/api/sessions",
      ...(header === undefined ? {} : { headers: { authorization: header } }),
    });
    assert.equal(response.statusCode, 401, `пропустил запрос без токена: "${header}"`);
    assert.match(response.json().error, /токен/);
  }
  await app.close();
});

test("lessons are listed, created and read back by id", async () => {
  const app = appWith();
  assert.deepEqual((await app.inject({ url: "/api/sessions", headers: { authorization: auth() } })).json(), {
    sessions: [],
  });

  const created = await app.inject({
    method: "POST",
    url: "/api/sessions",
    headers: { authorization: auth() },
    payload: { title: "  Дифференциальные уравнения  " },
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().session.id as string;
  assert.equal(created.json().session.title, "Дифференциальные уравнения");

  const listed = await app.inject({ url: "/api/sessions", headers: { authorization: auth() } });
  assert.deepEqual(
    listed.json().sessions.map((row: { id: string }) => row.id),
    [id],
  );
  assert.equal((await app.inject({ url: `/api/sessions/${id}`, headers: { authorization: auth() } })).json().session.title, "Дифференциальные уравнения");
  await app.close();
});

test("a lesson without a name is refused before anything is written", async () => {
  const app = appWith();
  for (const payload of ['{}', '{"title":"   "}', '{"title":7}', '"строка"', '[1,2]']) {
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: { authorization: auth(), "content-type": "application/json" },
      payload,
    });
    assert.equal(response.statusCode, 400, `пропустил тело ${payload}`);
    assert.match(response.json().error, /название/);
  }
  assert.deepEqual((await app.inject({ url: "/api/sessions", headers: { authorization: auth() } })).json().sessions, []);
  await app.close();
});

test("a body that is not JSON is refused by the server, not crashed on", async () => {
  const app = appWith();
  for (const payload of ["нет json", ""]) {
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: { authorization: auth(), "content-type": "application/json" },
      payload,
    });
    assert.equal(response.statusCode, 400, `пропустил тело "${payload}"`);
  }
  await app.close();
});

test("an unknown lesson id says which id is missing", async () => {
  const app = appWith();
  const response = await app.inject({ url: "/api/sessions/ses_нет", headers: { authorization: auth() } });
  assert.equal(response.statusCode, 404);
  assert.match(response.json().error, /ses_нет/);
  await app.close();
});

test("the model endpoint is reported without its key", async () => {
  const unconfigured = await appWith().inject({ url: "/api/model", headers: { authorization: auth() } });
  assert.deepEqual(unconfigured.json(), { configured: false });

  const app = appWith({ model: { endpoint: "http://127.0.0.1:8000/v1", model: "qwen", keyPresent: true } });
  const response = await app.inject({ url: "/api/model", headers: { authorization: auth() } });
  assert.deepEqual(response.json(), {
    configured: true,
    endpoint: "http://127.0.0.1:8000/v1",
    model: "qwen",
    keyPresent: true,
  });
  await app.close();
});

test("a missing build is named, not hidden behind a blank page", async () => {
  const uiDist = join(tmpdir(), "lth-интерфейс-не-собран");
  assert.equal(uiIsBuilt(uiDist), false);
  const app = appWith({ uiDist });
  const response = await app.inject({ method: "GET", url: "/" });
  assert.equal(response.statusCode, 404);
  assert.match(response.body, /не собран/);
  await app.close();
});

test("the built interface is served, deep links open the app, and /api stays JSON", async () => {
  const uiDist = mkdtempSync(join(tmpdir(), "lth-ui-"));
  writeFileSync(join(uiDist, "index.html"), "<script>window.__LTH__ = __LTH_CONFIG__;</script><title>уроки</title><div id=root></div>");
  mkdirSync(join(uiDist, "assets"), { recursive: true });
  writeFileSync(join(uiDist, "assets", "app.css"), ":root{color:red}");
  const app = appWith({ uiDist });
  assert.equal(uiIsBuilt(uiDist), true);

  assert.match((await app.inject("/")).body, /<div id=root>/);
  const asset = await app.inject("/assets/app.css");
  assert.equal(asset.statusCode, 200);
  assert.match(String(asset.headers["content-type"] ?? ""), /text\/css/);
  assert.match((await app.inject("/lessons/ses_1")).body, /<div id=root>/);

  const apiMiss = await app.inject({ url: "/api/нет", headers: { authorization: auth() } });
  assert.equal(apiMiss.statusCode, 404);
  assert.deepEqual(apiMiss.json(), { error: "не найдено" });
  await app.close();
});

test("files outside the built interface are not readable through it", async () => {
  const uiDist = mkdtempSync(join(tmpdir(), "lth-ui-"));
  writeFileSync(join(uiDist, "index.html"), "<title>уроки</title><script>window.__LTH__ = __LTH_CONFIG__;</script>");
  const app = appWith({ uiDist });

  for (const url of ["/package.json", "/../../package.json", "/%2e%2e/package.json", "/pnpm-lock.yaml"]) {
    const response = await app.inject(url);
    assert.doesNotMatch(response.body ?? "", /learntogether/, `${url} отдал файл репозитория`);
  }
  await app.close();
});

test("the served page receives the access token from the server", async () => {
  const uiDist = mkdtempSync(join(tmpdir(), "lth-ui-"));
  writeFileSync(join(uiDist, "index.html"), "<!doctype html><script>window.__LTH__ = __LTH_CONFIG__;</script>");
  const app = buildApp({ db: db(), token: "abc-123", uiDist });

  const page = await app.inject("/");
  assert.match(page.body, /window\.__LTH__ = \{"token":"abc-123","api":""\};/);
  assert.doesNotMatch(page.body, /__LTH_CONFIG__/);

  const deep = await app.inject("/lessons/ses_1");
  assert.match(deep.body, /"token":"abc-123"/);
  await app.close();
});

test("a token cannot escape the script tag it is written into", async () => {
  const uiDist = mkdtempSync(join(tmpdir(), "lth-ui-"));
  writeFileSync(join(uiDist, "index.html"), "<script>window.__LTH__ = __LTH_CONFIG__;</script>");
  const app = buildApp({ db: db(), token: "x</script><script>alert(1)</script>", uiDist });

  const page = await app.inject("/");
  assert.doesNotMatch(page.body, /<\/script><script>alert/, "токен закрыл тег и вставил чужой скрипт");
  assert.match(page.body, /\\u003c\/script/);
  await app.close();
});

test("a page that does not wait for configuration is served unchanged, and says so", async () => {
  const uiDist = mkdtempSync(join(tmpdir(), "lth-ui-"));
  writeFileSync(join(uiDist, "index.html"), "<title>без конфигурации</title>");
  const warnings: string[] = [];
  const original = console.error;
  console.error = (line: string) => warnings.push(String(line));
  const app = buildApp({ db: db(), token: "abc-123", uiDist });
  const body = (await app.inject("/")).body;
  console.error = original;

  assert.equal(body, "<title>без конфигурации</title>");
  assert.match(warnings.join(""), /нет метки __LTH_CONFIG__/);
  await app.close();
});

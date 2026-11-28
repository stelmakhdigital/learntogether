import test from "node:test";
import assert from "node:assert/strict";
import { serverConfigFromEnv } from "../src/index.ts";

const paths = { rootDir: "/opt/learntogether" };

test("defaults keep the server on this machine and invent a token", () => {
  const config = serverConfigFromEnv({}, paths);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.dbFile, "/opt/learntogether/data/app.db");
  assert.equal(config.uiDist, "/opt/learntogether/apps/ui/dist");
  assert.equal(config.generatedToken, true);
  assert.match(config.token, /^[0-9a-f-]{36}$/);
  assert.notEqual(serverConfigFromEnv({}, paths).token, config.token);
});

test("a non-loopback address without a token is refused, with a token it is allowed", () => {
  assert.throws(
    () => serverConfigFromEnv({ LTH_HOST: "0.0.0.0" }, paths),
    (error: Error) => /LTH_TOKEN/.test(error.message) && /сети/.test(error.message),
  );
  const open = serverConfigFromEnv({ LTH_HOST: "0.0.0.0", LTH_TOKEN: "open-7f2a" }, paths);
  assert.equal(open.token, "open-7f2a");
  assert.equal(open.generatedToken, false);
});

test("ports and addresses are checked where they are read", () => {
  assert.throws(() => serverConfigFromEnv({ LTH_PORT: "много" }, paths), /LTH_PORT/);
  assert.throws(() => serverConfigFromEnv({ LTH_PORT: "80.5" }, paths), /LTH_PORT/);
  assert.throws(() => serverConfigFromEnv({ LTH_PORT: "70000" }, paths), /LTH_PORT/);
  assert.throws(() => serverConfigFromEnv({ LTH_HOST: "сервер" }, paths), /LTH_HOST/);
  assert.equal(serverConfigFromEnv({ LTH_HOST: "::1", LTH_PORT: "9000" }, paths).port, 9000);
});

test("a token the wire cannot carry is refused at the door", () => {
  assert.throws(
    () => serverConfigFromEnv({ LTH_TOKEN: "проверочный-токен" }, paths),
    /ASCII/,
  );
  assert.throws(() => serverConfigFromEnv({ LTH_TOKEN: "abc def" }, paths), /ASCII/);
  assert.equal(serverConfigFromEnv({ LTH_TOKEN: "Ab3-x_9" }, paths).token, "Ab3-x_9");
});

test("the data location can be moved wholesale", () => {
  const config = serverConfigFromEnv({ LTH_DATA_DIR: "/mnt/disk/уроки", LTH_UI_DIST: "/tmp/ui" }, paths);
  assert.equal(config.dbFile, "/mnt/disk/уроки/app.db");
  assert.equal(config.uiDist, "/tmp/ui");
  assert.equal(serverConfigFromEnv({ LTH_DB: "/tmp/иная.db" }, paths).dbFile, "/tmp/иная.db");
});

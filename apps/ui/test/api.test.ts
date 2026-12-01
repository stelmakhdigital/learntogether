import test from "node:test";
import assert from "node:assert/strict";
import { api, ApiError } from "../src/api.ts";

type Seen = { init: RequestInit; url: string };

function withFetch(onFetch: (seen: Seen) => Response): (fn: () => Promise<unknown>) => Promise<void> {
  const real = globalThis.fetch;
  const realStore = globalThis.sessionStorage;
  const store = new Map<string, string>([["lth.token", "т"]]);
  return async (fn) => {
    globalThis.sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      length: 0,
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
    };
    globalThis.fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      onFetch({ url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url, init: init ?? {} });
      return Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    };
    try {
      await fn();
    } finally {
      globalThis.fetch = real;
      globalThis.sessionStorage = realStore;
    }
  };
}

test("a bodyless call does not claim a content-type", async () => {
  const seen: Seen[] = [];
  await withFetch((s) => {
    seen.push(s);
    return new Response("{}", { status: 200 });
  })(async () => {
    await api.deleteSession("ses_1");
    await api.saveProvider("http://x/v1", "m", "", "", 0, 0);
  });
  const del = seen.find((s) => s.url.includes("/v1/sessions/ses_1") && s.init.method === "DELETE");
  const put = seen.find((s) => s.init.method === "PUT");
  assert.ok(del !== undefined && put !== undefined);
  const delHeaders = del.init.headers as Record<string, string>;
  assert.equal(delHeaders["content-type"], undefined, "DELETE без тела не врал бы про content-type");
  assert.equal(del.init.body, undefined);
  const putHeaders = put.init.headers as Record<string, string>;
  assert.equal(putHeaders["content-type"], "application/json");
  assert.equal(typeof put.init.body, "string");
});

test("a refusal with a known code speaks the interface language", async () => {
  const real = globalThis.fetch;
  const realStore = globalThis.sessionStorage;
  const realLocal = globalThis.localStorage;
  const store = { get: new Map<string, string>([["lth.token", "т"]]), lang: new Map([["lth.lang", "en"]]) };
  globalThis.sessionStorage = {
    getItem: (k: string) => store.get.get(k) ?? null,
    setItem: (k: string, v: string) => store.get.set(k, v),
    removeItem: (k: string) => store.get.delete(k),
    length: 0,
    clear: () => store.get.clear(),
    key: (i: number) => [...store.get.keys()][i] ?? null,
  };
  globalThis.localStorage = {
    getItem: (k: string) => store.lang.get(k) ?? null,
    setItem: (k: string, v: string) => store.lang.set(k, v),
    removeItem: (k: string) => store.lang.delete(k),
    length: 0,
    clear: () => store.lang.clear(),
    key: (i: number) => [...store.lang.keys()][i] ?? null,
  };
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ error: "модель не настроена", code: "no_model" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
  try {
    await assert.rejects(() => api.turn("ses_1"), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "no_model");
      assert.equal(error.message, "no model configured — check settings");
      return true;
    });
    store.lang.set("lth.lang", "ru");
    await assert.rejects(() => api.turn("ses_1"), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.message, "модель не настроена — загляни в настройки");
      return true;
    });
  } finally {
    globalThis.fetch = real;
    globalThis.sessionStorage = realStore;
    globalThis.localStorage = realLocal;
  }
});

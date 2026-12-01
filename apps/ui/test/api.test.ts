import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../src/api.ts";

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

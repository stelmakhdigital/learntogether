import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../src/index.ts";

// Two minimal one-page PDFs, built byte-exact with a valid xref: the good one
// carries a sentence, the empty one only an empty content stream — a scan
// stand-in. Fixtures stay in-repo: the test must pass on a plane.
const GOOD =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA1IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA4OCA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDcyIDcyMCBUZCAoTGVzc29uIFBERiBtYXRlcmlhbDogZW50cm9weSBpcyBhIG1lYXN1cmUgb2YgbWljcm9zdGF0ZXMuKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM3OSAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQ0OQolJUVPRgo=";
const EMPTY =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA1IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAzMSA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDcyIDcyMCBUZCAoKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMyMiAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjM5MgolJUVPRgo=";

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function pdf(token: string): Record<string, string> {
  return { ...auth(token), "content-type": "application/pdf" };
}

test("a PDF arrives as bytes and lands in the transcript as text", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth(s.token), payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const res = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/material/pdf?name=${encodeURIComponent("конспект.pdf")}`,
    headers: pdf(s.token),
    payload: Buffer.from(GOOD, "base64"),
  });
  assert.equal(res.statusCode, 200);
  const body = res.json<{ seq: number; truncated: boolean }>();
  assert.equal(body.truncated, false);
  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth(s.token) })
  ).json<{ events: { type: string; payload: { name?: string; text?: string } }[] }>();
  const material = feed.events.find((e) => e.type === "material");
  assert.ok(material !== undefined);
  assert.equal(material.payload.name, "конспект.pdf");
  assert.match(material.payload.text ?? "", /entropy is a measure of microstates/);
  await s.close();
});

test("a scan without a text layer and a broken file name themselves, honestly", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth(s.token), payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const scan = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/material/pdf`,
    headers: pdf(s.token),
    payload: Buffer.from(EMPTY, "base64"),
  });
  assert.equal(scan.statusCode, 422);
  assert.equal(scan.json<{ code: string }>().code, "pdf_no_text");
  const junk = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/material/pdf`,
    headers: pdf(s.token),
    payload: Buffer.from("это не pdf, это считалка"),
  });
  assert.equal(junk.statusCode, 422);
  assert.equal(junk.json<{ code: string }>().code, "pdf_unreadable");
  await s.close();
});

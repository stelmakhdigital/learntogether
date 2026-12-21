// Двери метода на живой модели. Скриптовый транспорт доказывает, что сервер
// держит дверь; здесь вопрос другой: ведёт ли себя учитель по-настоящему так,
// как промпт обещает — три проба по очереди, предсказание до объяснения, путь
// после пробов. Прогон печатает доказательства (порядок проверок и отказов),
// а не только вердикт.
//   node ui-test/2026-12-10b/method-live.mjs
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { openDb, migrate, openCheckOf } from "../../packages/data/src/index.ts";
import { serve } from "./fixture.mjs";

const SRC = "data/app.db";
const DB = ".tmp/method-live.db";
const PORT = 8899;
const TURNS = 16;

if (!existsSync(SRC)) {
  console.log("FAIL  нет data/app.db — прогону негде взять настроенную модель");
  process.exit(1);
}
for (const suffix of ["", "-wal", "-shm"]) {
  const from = SRC + suffix;
  const to = DB + suffix;
  if (existsSync(to)) rmSync(to);
  if (existsSync(from)) copyFileSync(from, to);
}
// чужой прогон не должен оставить недоеденную WAL-пару на новом файле
const ready = openDb(DB);
migrate(ready, new URL("../../packages/data/migrations", import.meta.url).pathname, DB);
ready.close();

const { stop } = await serve(DB, PORT);
const B = `http://127.0.0.1:${PORT}`;
const api = async (method, url, body) => {
  const r = await fetch(B + url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const events = async (id) => (await api("GET", `/v1/sessions/${id}/events`)).json?.events ?? [];

const created = await api("POST", "/v1/sessions", { title: "Метод: пробы и предсказания" });
if (created.status !== 200 && created.status !== 201) {
  console.log("FAIL  урок не создан:", created.status, JSON.stringify(created.json));
  stop();
  process.exit(1);
}
const id = created.json.id;
console.log("урок", id);

const lines = [];

// основной цикл: ход учителя → если открыта проверка, ответить → дальше
const db = openDb(DB);
let closed = false;
for (let turn = 0; turn < TURNS && !closed; turn += 1) {
  const t0 = Date.now();
  const r = await api("POST", `/v1/sessions/${id}/turn`, {});
  const evs = await events(id);
  const phase = evs.filter((e) => e.type === "phase").at(-1)?.payload["phase"] ?? "?";
  lines.push(`ход ${turn + 1}: ${r.status} за ${((Date.now() - t0) / 1000).toFixed(0)}с, фаза ${phase}`);
  const open = openCheckOf(db, id);
  if (open === undefined) {
    const last = evs.at(-1);
    if (last?.type === "turn_failed") lines.push(`  учитель остановлен: ${JSON.stringify(last.payload["why"] ?? last.payload["error"])}`);
    if (phase === "held") closed = true;
    continue;
  }
  const answer = open.kind === "free" ? "объясняю своими словами: это число микросостояний" : 0;
  const a = await api("POST", `/v1/sessions/${id}/answer`, { check_id: open.id, answer });
  lines.push(`  ответ на ${open.id} (${open.kind}) → ${a.status}`);
}

const evs = await events(id);
db.close();
const verdictOf = new Map(evs.filter((e) => e.type === "verdict").map((e) => [e.payload["check_id"], e.payload["verdict"]]));
const firstPlan = evs.find((e) => e.type === "plan")?.seq ?? Infinity;
const checks = evs
  .filter((e) => e.type === "check")
  .map((e) => ({
    seq: e.seq,
    purpose: e.payload["purpose"] ?? "understand",
    node: e.payload["plan_node"] ?? "",
    graded: verdictOf.has(e.payload["check_id"]),
    verdict: verdictOf.get(e.payload["check_id"]) ?? null,
    beforePlan: e.seq < firstPlan,
  }));
const refusals = evs.filter((e) => e.type === "tool_failed").map((e) => `${e.payload["tool"]}: ${e.payload["why"]}`);

console.log("\nлента метода:");
for (const line of lines) console.log(" ", line);
console.log("\nпроверки:");
for (const c of checks) console.log(`  #${c.seq} ${c.purpose}${c.node ? " · " + c.node : ""} — ${c.graded ? c.verdict : "ждёт"}`);
if (refusals.length > 0) {
  console.log("\nотказы сервера:");
  for (const r of refusals.slice(0, 6)) console.log("  ", r);
}

const fail = [];
const probesBeforePlan = checks.filter((c) => c.beforePlan && c.purpose === "probe");
const gradedProbes = checks.filter((c) => c.purpose === "probe" && c.graded);
if (checks.length === 0) fail.push("учитель не задал ни одной проверки — проверить настройки модели");
else {
  if (probesBeforePlan.length < 3)
    fail.push(`до пути разведано пробом ${probesBeforePlan.length} вопроса, ждали три (из ${checks.filter((c) => c.beforePlan).length} проверок до плана)`);
  if (checks.some((c) => c.beforePlan && c.purpose !== "probe"))
    fail.push("до плана есть проверка не-проб: учитель переспрашивает, не разобравшись в уровне");
}
const plannedAt = evs.find((e) => e.type === "phase" && e.payload["phase"] === "planned")?.seq;
if (plannedAt !== undefined && gradedProbes.length < 3)
  fail.push(`путь открыт после ${gradedProbes.length} оценённых пробов — серверная дверь не сработала`);
for (const c of checks.filter((x) => x.purpose === "understand" && /^[a-z0-9-]{2,30}$/.test(x.node) && x.graded)) {
  const predicted = checks.some((x) => x.purpose === "predict" && x.node === c.node && x.seq < c.seq && x.graded);
  if (!predicted) fail.push(`по шагу «${c.node}» понимании проверено без разобранного предсказания (#${c.seq})`);
}
if (checks.length > 0 && firstPlan === Infinity && plannedAt === undefined && checks.length >= 6)
  fail.push("за 6+ проверок путь не нарисован — метод не доходит до плана");

await api("DELETE", `/v1/sessions/${id}`);
stop();
if (fail.length > 0) {
  console.log("\nFAIL\n " + fail.join("\n "));
  process.exit(1);
}
console.log("\nOK   живая модель идёт методом: три проба до пути, предсказание раньше проверки пониманием");

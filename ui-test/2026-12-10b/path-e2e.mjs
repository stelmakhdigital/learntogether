// Сквозная проверка пути: урок рисует план, текает проверки, держится — и
// отдаёт карту на добычу. Живая модель, реальные ходы.
const B = "http://127.0.0.1:8789";
const j = async (u, o) => (await fetch(B + u, o)).json();
const post = (u, b) => j(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) });
const { id } = await post("/v1/sessions", { title: "Почему рекурсия завершается" });
console.log("сессия:", id.slice(4, 12));
let phase = "start";
for (let i = 0; i < 10 && phase !== "held"; i += 1) {
  const ev = await j(`/v1/sessions/${id}/events`);
  const events = ev.events ?? ev;
  const lesson = (await j(`/v1/sessions/${id}`)).lesson ?? {};
  phase = lesson.phase ?? phase;
  const open = [...events].reverse().find((e) => e.type === "check" && !JSON.stringify(e.payload).includes('"verdict"'));
  const answered = new Set((events.filter((e) => e.type === "verdict")).map((e) => e.payload.check_id));
  const waiting = open && !answered.has(open.payload.check_id) ? open : null;
  if (waiting !== null) {
    const cid = waiting.payload.check_id;
    const r = waiting.payload.free === true
      ? await post(`/v1/sessions/${id}/answer`, { check_id: cid, answer: "Функция вызывается на меньшем входе, и каждый шаг приближает к условию выхода; стек конечен, значит вызовов конечное число." })
      : await post(`/v1/sessions/${id}/answer`, { check_id: cid, answer: 0 });
    console.log(`ход ${i}: ответ на проверку (${waiting.payload.free ? "free" : "choice"}) →`, JSON.stringify(r).slice(0, 60));
  } else {
    await post(`/v1/sessions/${id}/say`, { text: phase === "start" ? "Хочу понять, почему рекурсия не идёт в бесконечность — объясни с нуля" : "Продолжай, я готов." });
    const t = await post(`/v1/sessions/${id}/turn`);
    console.log(`ход ${i}: ход учителя stop=${t.stop ?? "?"} фаза=${phase}`);
  }
}
await new Promise((r) => setTimeout(r, 9000));
const ev2 = await j(`/v1/sessions/${id}/events`);
const events2 = ev2.events ?? ev2;
const plan = [...events2].reverse().find((e) => e.type === "plan");
console.log("фазы:", events2.filter((e) => e.type === "phase").map((e) => e.payload.phase).join("→"));
console.log("план:", plan ? `${plan.payload.nodes.length} шагов: ` + plan.payload.nodes.map((n) => n.title).join(" → ") : "НЕТ");
console.log("теги проверок:", events2.filter((e) => e.type === "check").map((e) => e.payload.plan_node || "—").join(","));
console.log("цепочки:", events2.filter((e) => e.type === "chain").length, "| добыча:", JSON.stringify(events2.filter((e) => e.type === "extract").map((e) => e.payload)));
const jobs = await j("/v1/jobs");
console.log("jobs:", (jobs.jobs ?? []).filter((x) => x.session_id === id).map((x) => x.kind + ":" + x.status).join(",") || "—");
const g = await j("/v1/graph");
console.log("граф:", g.nodes.length, "узлов,", g.edges.length, "рёбер,", (g.chains ?? []).length, "цепочек");

// Сквозная проверка: живой урок наполняет граф (node_add/link_add у учителя).
const B = "http://127.0.0.1:8789";
const post = async (url, body) => (await fetch(B + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json();
const get = async (url) => (await fetch(B + url)).json();

const { id } = await post("/v1/sessions", { title: "Что такое срез в Go" });
console.log("сессия:", id.slice(4, 12));
const answers = [
  "Объясни с нуля: что такое срез в Go и зачем он, если есть массив?",
  "Кажется, срез — это окно над массивом: указатель на данные, длина и вместимость. Правильно?",
  "Понял: append может переехать в новый массив, если вместимости не хватит.",
  "Да, готов — закрой тему.",
];
for (let i = 0; i < answers.length; i += 1) {
  await post(`/v1/sessions/${id}/say`, { text: answers[i] });
  const t = await post(`/v1/sessions/${id}/turn`);
  console.log(`ход ${i + 1}: фразы=${t.spoken ?? "—"}, проверки=${(t.checks ?? []).length}`);
  // если учитель открыл проверку — отвечаем по reference-логике
  const ev = await get(`/v1/sessions/${id}/events`);
  const events = ev.events ?? ev;
  const open = [...events].reverse().find((e) => e.type === "check" && !e.payload?.grade);
  if (open?.payload?.id) {
    await post(`/v1/sessions/${id}/answer`, { check_id: open.payload.id, answer: answers[Math.min(i + 1, answers.length - 1)] });
    console.log(`  → отвечено на проверку ${String(open.payload.id).slice(0, 10)}`);
  }
}
const g = await get("/v1/graph");
const mine = g.nodes.filter((n) => n.session === id);
console.log(`ГРАФ: всего ${g.nodes.length} узлов, из этого урока — ${mine.length}:`, mine.map((n) => `${n.kind}:${n.title}`).join(", ") || "НИЧЕГО");
const ev2 = (await get(`/v1/sessions/${id}/events`));
const tools = (ev2.events ?? ev2).map((e) => e.type);
console.log("события урока:", [...new Set(tools)].join(", "));

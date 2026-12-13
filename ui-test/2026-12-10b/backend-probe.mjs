// Бэкенд-ревизия: каждая ручка /v1 живым HTTP-вызовом по логике продукта.
// Демо-БД не портим: свои сессии/колоды удаляем, PUT — круговые (GET→PUT как есть).
const base = process.argv[2] ?? "http://127.0.0.1:8789";
const rows = [];
async function call(name, method, path, body, expect = [200], want) {
  let status = 0, json = null, err = null;
  try {
    const r = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    status = r.status;
    json = await r.json().catch(() => null);
  } catch (e) { err = String(e).slice(0, 60); }
  const ok = expect.includes(status) && (want ? want(json) : true);
  rows.push({ name, call: `${method} ${path}`, status: err ? "СЕТЬ" : status, ok, note: err ?? "" });
  return json;
}
const id = (o) => o?.id ?? o?.sessions?.[0]?.id;

// --- чтение ---
await call("health", "GET", "/health", undefined, [200]);
const sessions = await call("sessions список", "GET", "/v1/sessions", undefined, [200], (j) => Array.isArray(j) && j.length);
const ses = sessions?.find((s) => s.kind !== "practice")?.id ?? sessions?.[0]?.id;
const prac = sessions?.find((s) => s.kind === "practice")?.id;
await call("сессия", "GET", `/v1/sessions/${ses}`, undefined, [200]);
await call("покрытие", "GET", `/v1/sessions/${ses}/coverage`, undefined, [200]);
await call("исходящие", "GET", `/v1/sessions/${ses}/outbound`, undefined, [200]);
const graph = await call("граф", "GET", "/v1/graph", undefined, [200], (j) => Array.isArray(j?.nodes) && j.nodes.length);
const nid = graph?.nodes?.[0]?.id;
await call("узел", "GET", `/v1/nodes/${nid}`, undefined, [200]);
await call("поиск", "GET", "/v1/search?q=" + encodeURIComponent("градиент"), undefined, [200]);
await call("цепочки", "GET", "/v1/chains", undefined, [200], (j) => Array.isArray(j?.chains ?? j) && (j?.chains ?? j).length);
await call("колоды", "GET", "/v1/decks", undefined, [200]);
await call("очередь", "GET", "/v1/reviews/queue", undefined, [200]);
await call("счётчик", "GET", "/v1/reviews/count", undefined, [200]);
await call("статистика", "GET", "/v1/reviews/stats", undefined, [200]);
await call("провайдеры", "GET", "/v1/providers", undefined, [200]);
await call("провайдер", "GET", "/v1/settings/provider", undefined, [200]);
await call("тест провайдера", "POST", "/v1/settings/provider/test", undefined, [200]);
const provs = await call("список провайдеров", "GET", "/v1/providers", undefined, [200]);
const pid = (provs?.providers ?? provs)?.[0]?.id;
if (pid) await call("тест провайдера по id", "POST", `/v1/providers/${pid}/test`, undefined, [200]);
await call("модели/пресеты", "GET", "/v1/settings/models", undefined, [200]);
await call("промпты", "GET", "/v1/settings/prompts", undefined, [200]);
await call("темы", "GET", "/v1/settings/themes", undefined, [200]);
await call("fsrs", "GET", "/v1/settings/fsrs", undefined, [200]);
await call("диктовка настройки", "GET", "/v1/settings/dictation", undefined, [200]);
await call("плагины", "GET", "/v1/plugins", undefined, [200]);
await call("задания", "GET", "/v1/jobs", undefined, [200]);
await call("строки", "GET", "/v1/strings", undefined, [200]);
const exp = await call("экспорт", "GET", "/v1/export", undefined, [200], (j) => typeof j === "object" && j !== null);

// --- лента: хвост и подписка afterSeq (архитектура — polling, не SSE) ---
const tail = await call("лента ?last", "GET", `/v1/sessions/${ses}/events?last`, undefined, [200], (j) => Array.isArray(j?.events) && j.events.length);
const lastSeq = Math.max(0, ...(tail?.events ?? []).map((e) => e.seq));
await call("лента ?afterSeq", "GET", `/v1/sessions/${ses}/events?afterSeq=${lastSeq}`, undefined, [200], (j) => Array.isArray(j?.events));

// --- запись: круговые ---
await call("провайдер PUT (как есть)", "PUT", "/v1/settings/provider", (await (await fetch(base + "/v1/settings/provider")).json()).provider, [200]);
await call("fsrs PUT (как есть)", "PUT", "/v1/settings/fsrs", (await (await fetch(base + "/v1/settings/fsrs")).json()).fsrs, [200]);
await call("темы PUT (как есть)", "PUT", "/v1/settings/themes", await (await fetch(base + "/v1/settings/themes")).json(), [200]);
await call("промпт PUT (как есть)", "PUT", "/v1/settings/prompts/teacher", { text: (await (await fetch(base + "/v1/settings/prompts")).json())?.teacher?.text ?? "" }, [200, 404]);
await call("import dry (свой экспорт)", "POST", "/v1/import?dry=true", exp, [200]);
await call("updates check недоступн.", "POST", "/v1/updates/check", { url: "http://127.0.0.1:9/feed.json" }, [502]);
await call("updates check мусор", "POST", "/v1/updates/check", {}, [400]);
await call("плагины install мусор", "POST", "/v1/plugins/install", { url: "not-a-url" }, [400], (j) => !!j?.error);
await call("плагины delete несущ.", "DELETE", "/v1/plugins/__нет__", undefined, [404]);
await call("диктовка пустая", "POST", "/v1/dictate", {}, [400, 415, 503]);

// --- жизненный цикл сессии: урок ---
const s1 = await call("создать урок", "POST", "/v1/sessions", { title: "Проб: дроби", kind: "teach" }, [201]);
const sid = id(s1);
await call("заголовок PATCH", "PATCH", `/v1/sessions/${sid}`, { title: "Проб: дроби 2" }, [200]);
await call("say", "POST", `/v1/sessions/${sid}/say`, { text: "Объясни, что такое дробь" }, [201]);
// ждём реплику учителя (мок отвечает) — поллинг GET сессии
// учитель отвечает на ход: say, затем turn (409 = занята очередь — ждать)
let turn = 0;
for (let t = Date.now(); Date.now() - t < 20000;) {
  const r = await fetch(`${base}/v1/sessions/${sid}/turn`, { method: "POST" });
  turn = r.status;
  if (r.status === 200) break;
  await new Promise((z) => setTimeout(z, 2000));
}
rows.push({ name: "ход принят", call: "POST /v1/sessions/:id/turn", status: turn, ok: turn === 200, note: "" });
let teacher = false;
for (let t = Date.now(); Date.now() - t < 25000 && !teacher;) {
  await new Promise((r) => setTimeout(r, 1500));
  const ev = await (await fetch(`${base}/v1/sessions/${sid}/events?afterSeq=0`)).json().catch(() => null);
  teacher = (ev?.events ?? []).some((e) => e.actor === "teacher" && e.type === "say");
}
rows.push({ name: "учитель ответил (мок)", call: "GET /v1/sessions/:id/events?afterSeq", status: teacher ? "есть" : "нет", ok: teacher, note: "" });
{
  const mm = await (await fetch(base + "/v1/settings/models")).json().catch(() => ({}));
  const preset = mm?.presets?.[0]?.name ?? mm?.presets?.[0];
  if (preset) await call("модель: пресет", "POST", `/v1/sessions/${sid}/model`, { preset }, [200, 404]);
  await call("модель: по имени", "POST", `/v1/sessions/${sid}/model`, { model: "mock-teacher" }, [200]);
}
await call("sidechat", "POST", `/v1/sessions/${sid}/sidechat`, { question: "А поподробнее?", quote: "дробь" }, [200, 201, 503, 502]);
await call("sidechat carry", "POST", `/v1/sessions/${sid}/sidechat/carry`, {}, [200, 201, 400, 404, 409]);
await call("противоречие", "POST", `/v1/sessions/${sid}/contradiction`, { text: "раньше говорили иначе" }, [200, 201, 400, 404]);
await call("фон", "POST", `/v1/sessions/${sid}/background`, { instruction: "я знаю только целые" }, [200, 201, 202, 404]);
await call("материал", "POST", `/v1/sessions/${sid}/material`, { name: "нота.txt", text: "Дробь — часть целого." }, [200, 201]);
await call("исследовать", "POST", `/v1/sessions/${sid}/research`, {}, [200, 202, 404, 503]);
await call("извлечь", "POST", `/v1/sessions/${sid}/extract`, {}, [200, 202, 404]);
await call("ход", "POST", `/v1/sessions/${sid}/turn`, {}, [200, 202, 409, 503]);
{
  let gone = false;
  for (let t = Date.now(); Date.now() - t < 30000 && !gone;) {
    const r = await fetch(`${base}/v1/sessions/${sid}`, { method: "DELETE" });
    gone = r.status === 200;
    if (!gone) await new Promise((z) => setTimeout(z, 2000));
  }
  rows.push({ name: "удаление урока (ждёт окончания)", call: `DELETE /v1/sessions/:id`, status: gone ? "200" : "занят >30с", ok: gone, note: "" });
}

// --- практика: выбор/снятие узла ---
if (prac) {
  const nodes = await call("практика: узлы", "GET", `/v1/sessions/${prac}/practice/nodes`, undefined, [200]);
  const pn = nodes?.nodes?.[0]?.id ?? graph?.nodes?.[1]?.id;
  await call("практика: добавить узел", "POST", `/v1/sessions/${prac}/practice/nodes`, { nodeId: pn }, [200, 201]);
  await call("практика: снять узел", "DELETE", `/v1/sessions/${prac}/practice/nodes/${pn}`, undefined, [200, 204]);
}

// --- граф: relayout preview + позиции roundtrip ---
{
  const rl = await call("relayout preview", "POST", "/v1/graph/relayout", { spread: 300, params: { repulsion: 900 } }, [200], (j) => Array.isArray(j?.nodes ?? j?.positions));
  const pts = (rl?.nodes ?? rl?.positions ?? []).slice(0, 3).map((n) => ({ id: n.id, x: n.x, y: n.y }));
  if (pts.length) await call("позиции сохранить", "POST", "/v1/graph/positions", { positions: pts }, [200]);
}

// --- колоды: жизнь ---
const dk = await call("колода создать", "POST", "/v1/decks", { title: "Проб-колода" }, [200]);
const deckId = dk?.deck?.id;
if (deckId) {
  await call("карточки импорт", "POST", `/v1/decks/${deckId}/cards/import`, { text: "В: что такое дробь?\tО: часть целого" }, [200, 201]);
  await call("колода удалить", "DELETE", `/v1/decks/${deckId}`, undefined, [200, 204]);
}

// --- verdict-цифра через API: очередь после reseed отвечает ---
const queue = await (await fetch(base + "/v1/reviews/queue")).json().catch(() => null);
const q0 = queue?.cards?.[0];
if (q0?.id ?? q0?.card_id) {
  await call("reviews/answer", "POST", "/v1/reviews/answer", { card_id: q0.id ?? q0.card_id, answer: "часть целого", confidence: 3 }, [200, 201, 503]);
}

// --- сводка ---
const bad = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? "OK " : "FAIL"} ${r.call.padEnd(52)} ${String(r.status).padEnd(6)} ${r.name} ${r.note}`);
console.log(`\nпроверено: ${rows.length} · падений: ${bad.length}`);
process.exit(bad.length ? 1 : 0);

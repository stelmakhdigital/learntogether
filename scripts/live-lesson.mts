/**
 * A lesson on a real model, driven the way the window will drive it: HTTP only.
 * The learner here is a script with canned answers — it exists to show what the
 * teacher does (замер, план, шаг, проверка, вердикт), not to be a good student.
 *
 *   LTH_URL=http://127.0.0.1:8787 LTH_TOKEN=... node scripts/live-lesson.mts "Тема"
 */
const url = process.env.LTH_URL ?? "http://127.0.0.1:8787";
const token = process.env.LTH_TOKEN ?? "";
const title = process.argv[2] ?? "Второе начало термодинамики";
const rounds = Number(process.argv[3] ?? 5);

const ANSWERS = [
  "в замкнутой системе энтропия не убывает: рассеянной энергии нет причины собираться назад",
  "энтропия больше там, где то же тепло размазано по комнате, а не собрано в чашке",
];
const REASONING = "сравнила с примером про чашку чая: тепло само не собирается назад";
/** What this pretend learner says when the teacher asks something freely (in probing). */
const SAY = [
  "наверное, часть тепла просто исчезла — я не видела, чтобы чай сам нагревался",
  "тепло не исчезло: оно рассеялось в воздухе и столе, энергии стало не меньше",
  "обратно само не соберётся: у рассеянной энергии нет причины собираться назад",
];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${url}/api${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw new Error(`${response.status} ${path}: ${JSON.stringify(body)}`);
  return body as T;
}

type Journal = { journal: { facts: string[]; calls: { name: string; denial: string | null }[]; calls_total: number } };

function fact(journal: Journal, pattern: RegExp): string | null {
  return journal.journal.facts.map((line) => line.trim()).find((line) => pattern.test(line)) ?? null;
}

const created = await api<{ session: { id: string } }>("/sessions", { method: "POST", body: JSON.stringify({ title }) });
const id = created.session.id;
console.log(`урок ${id}: ${title}`);

for (let round = 1; round <= rounds; round += 1) {
  const turned = await api<{ turn: { text: string; calls: { name: string; ok: boolean; code: string | null }[]; usage: unknown; stopped: string; limit: string | null } }>(
    `/sessions/${id}/turn`,
    { method: "POST", body: "{}" },
  );
  const turn = turned.turn;
  console.log(`\n[ход ${round}] ${turn.stopped === "limit" ? `предел (${turn.limit})` : "модель договорила"}`);
  for (const call of turn.calls) console.log(`  ${call.ok ? "+" : "−"} ${call.name}${call.ok ? "" : ` → ${String(call.code)}`}`);
  if (turn.text !== "") console.log(`  речь: ${turn.text.replace(/\s+/g, " ").slice(0, 400)}`);
  console.log(`  токены: ${JSON.stringify(turn.usage ?? null)}`);

  let journal = await api<Journal>(`/sessions/${id}/journal`);
  const open = fact(journal, /^Открытая проверка/);
  if (open === null) {
    console.log(`  проверок нет; ${fact(journal, /^Фаза:/) ?? ""}`);
    if ((fact(journal, /^Фаза: (closing|done)/) ?? "") !== "") break;
    if (turn.text !== "") {
      const said = SAY[Math.min(round - 1, SAY.length - 1)]!;
      const spoke = await api<{ said: { seq: number } }>(`/sessions/${id}/say`, { method: "POST", body: JSON.stringify({ text: said }) });
      console.log(`  ученик сказал: ${said} (событие ${spoke.said.seq})`);
    }
    continue;
  }

  const isExplain = /^Открытая проверка \S+ \(explain\)/.test(open);
  const options = (fact(journal, /варианты для ученика/) ?? "")
    .split("|")
    .map((option) => option.replace(/^\s*\d\)\s*/, "").trim())
    .filter((option) => option !== "");
  console.log(`  вопрос (${isExplain ? "свободный" : `выбор из ${options.length}`}): ${open.replace(/^Открытая проверка \S+ \((choice|explain)\): /, "").slice(0, 200)}`);

  const body = isExplain
    ? { text: ANSWERS[Math.min(round - 1, ANSWERS.length - 1)]!, confidence: 70, reasoning: REASONING }
    : { chosen: (round - 1) % Math.max(options.length, 1), confidence: 60, reasoning: REASONING };

  let answered: { answer: { verdict: { status: string; reason: string } | null } } | { error: string; code: string };
  try {
    answered = await api<{ answer: { verdict: { status: string; reason: string } | null } }>(`/sessions/${id}/answer`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  } catch (error) {
    // A failed grade is a result, not the end of the lesson: the answer stayed in
    // the base, the check stayed open, and the next round shows both.
    answered = { error: String(error).slice(0, 300), code: "see_error" };
  }
  if ("answer" in answered) {
    console.log(`  ответ: ${JSON.stringify(isExplain ? body.text : `вариант ${String(body.chosen)}`)}`);
    console.log(`  вердикт: ${answered.answer.verdict === null ? "нет (ждёт оценщика)" : `${answered.answer.verdict.status} — ${answered.answer.verdict.reason}`}`);
  } else {
    console.log(`  ответ не принят: ${answered.code} — ${answered.error}`);
  }

  journal = await api<Journal>(`/sessions/${id}/journal`);
}

const last = await api<Journal>(`/sessions/${id}/journal`);
console.log("\n=== итог урока ===");
for (const line of last.journal.facts) console.log(`  ${line}`);
console.log(`  вызовов инструментов: ${last.journal.calls_total}`);
const denials = last.journal.calls.filter((call) => call.denial !== null);
console.log(`  отказов: ${denials.length}${denials.length > 0 ? ` (${denials.map((call) => `${call.name}→${String(call.denial)}`).join(", ")})` : ""}`);
console.log(`\nбаза урока: ${url}/api/sessions/${id}`);

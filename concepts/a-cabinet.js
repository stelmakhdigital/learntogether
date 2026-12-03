// Концепт A «Кабинет»: роутер по hash + сборка экрана из настоящих данных.
// Данные в DOM только через textContent (createElement); innerHTML тут не используется вовсе.
(() => {
  const D = window.LTH || { sessions: [], feed: [], checks: [], nodes: [], edges: [], cards: [], decks: [] };
  const state = new URLSearchParams(location.search).get("state");
  const PHASES = [["start", "старт"], ["aim", "цель"], ["probing", "проверяю"], ["teaching", "объясняю"], ["checking", "закрепляю"], ["summary", "итог"]];
  const KIND = { concept: "#9fb4c9", goal: "#d8a657", aim: "#d8a657", source: "#7fb0a5", question: "#c98a92" };
  const NAV = [["list", "Уроки"], ["graph", "Граф"], ["decks", "Колоды"], ["reviews", "Повторения"]];
  const SHELF = { list: "Уроки", lesson: "Уроки", practice: "Практика", graph: "Узлы", reviews: "Повторения", decks: "Колоды", settings: "Уроки" };

  const el = (tag, attrs = {}, kids = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid) n.append(typeof kid === "object" ? kid : document.createTextNode(String(kid)));
    return n;
  };
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null) n.setAttribute(k, v);
    return n;
  };
  const ago = (iso) => {
    const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 6e4));
    return m < 60 ? m + "m" : m < 1440 ? Math.floor(m / 60) + "h" : Math.floor(m / 1440) + "d";
  };
  // Формулы из вывода модели — недоверенный текст: разбираем в настоящие символы, без HTML.
  const plain = (s = "") => s
    .replace(/\\rightarrow|\\to/g, "→").replace(/\\times/g, "×").replace(/\\approx/g, "≈")
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, "($1)/($2)")
    .replace(/[_^]\{?([0-9A-Za-z])\}?/g, (_, c) => ({ "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉", "n": "ₙ", "B": "ʙ" }[c] || c))
    .replace(/\$/g, "");

  const spread = document.getElementById("spread");
  const margin = document.getElementById("margin");
  const go = (r) => { location.hash = r; };
  const note = (title, kids) => el("section", { class: "note" }, [el("h4", { text: title })].concat(kids));
  const kv = (rows) => el("div", { class: "kv" }, rows.flatMap(([k, v]) => [el("span", { text: k }), el("b", { text: String(v) })]));

  // ---------- состояние экрана: пусто / загрузка / ошибка ----------
  const stateBox = () => {
    if (state === "loading") return el("div", { class: "state", role: "status" }, [el("span", { class: "spinner" }), "читаю lessons.db…"]);
    if (state === "error") return el("div", { class: "state", "data-tone": "error", role: "alert" }, [
      el("p", { text: "Локальный сервер не отвечает. Данные на экране могут быть не свежими." }),
      el("div", { class: "row" }, el("button", { class: "btn btn-primary", type: "button", text: "Повторить", onclick: () => location.reload() })),
    ]);
    return null;
  };
  const empty = (what) => el("div", { class: "state" }, el("p", { text: `Пусто: ${what}. Создай урок — он появится здесь.` }));

  // ---------- указатель ----------
  function chrome(route) {
    document.getElementById("nav").replaceChildren(...NAV.map(([key, label], i) => el("li", {}, el("button", {
      type: "button", "aria-current": route === key || (key === "list" && ["lesson", "practice"].includes(route)) ? "page" : null,
      onclick: () => go(key),
    }, [el("i", { text: String(i + 1).padStart(2, "0") }), label]))));
    document.getElementById("shelf-title").textContent = SHELF[route] || "Уроки";
    const items = route === "graph"
      ? D.nodes.slice(0, 10).map((n) => ({ t: n.title, m: [n.kind, n.rating ? "★" + n.rating : "без оценки"], on: false }))
      : route === "reviews"
        ? D.cards.map((c) => ({ t: c.cue, m: [c.deck, c.result || "не отвечен"], on: false }))
        : D.sessions.slice(0, 9).map((s) => ({ t: s.title, m: [s.phase, ago(s.at)].concat(s.waiting ? ["ждёт ответа"] : []), on: route !== "list" && route !== "settings", wait: s.waiting }));
    document.getElementById("shelf").replaceChildren(...items.map((it) => el("li", {}, el("button", {
      type: "button", "aria-current": it.on ? "page" : null,
      onclick: () => go(route === "graph" ? "graph" : route === "reviews" ? "reviews" : "lesson"),
    }, [
      el("span", { class: "s-title", text: it.t }),
      el("span", { class: "s-meta" }, it.m.map((x, i) => el("span", { class: it.wait && i === 2 ? "wait" : null, text: x }))),
    ]))));
  }

  // ---------- развороты ----------
  const head = (eyebrow, title, dedication) => [
    el("p", { class: "eyebrow", text: eyebrow }),
    el("h1", { class: "title", text: title }),
    dedication ? el("p", { class: "dedication", text: dedication }) : null,
    el("hr", { class: "rule" }),
  ];

  function viewList() {
    if (!D.sessions.length) return [empty("нет ни одного урока")];
    const rows = D.sessions.map((s, i) => el("tr", {}, [
      el("td", { class: "n", text: String(i + 1).padStart(2, "0") }),
      el("td", { class: "t" }, el("button", { type: "button", text: s.title, onclick: () => go(s.kind === "practice" ? "practice" : "lesson") })),
      el("td", { class: "m" }, el("span", { text: (s.kind === "practice" ? "практика" : "урок") + " · " + s.phase })),
      el("td", { class: "m" }, el("span", { style: s.waiting ? "color:var(--brass)" : null, text: s.waiting ? `ждёт ответа · ${s.waiting}` : ago(s.at) })),
    ]));
    return [
      ...head("очередь", "Чему учимся", "Урок ведёт учитель-агент; проверка ставит сервер, а не модель. Знания оседают в графе и возвращаются на повторение."),
      el("table", { class: "bib" }, [
        el("thead", {}, el("tr", {}, [el("th", { text: "№" }), el("th", { text: "Тема" }), el("th", { text: "Режим · фаза" }), el("th", { text: "Состояние" })])),
        el("tbody", {}, rows),
      ]),
      el("div", { class: "row" }, [
        el("button", { class: "btn btn-primary", type: "button", text: "Новый урок", onclick: () => go("lesson") }),
        el("button", { class: "btn", type: "button", text: "Практика", onclick: () => go("practice") }),
        el("kbd", { text: "n" }),
      ]),
    ];
  }

  function lessonLine(ev) {
    if (ev.type === "aim") return el("div", { class: "line system" }, [
      el("div", { class: "who", text: "цель" }), el("p", { text: ev.aim + " · " + (ev.ready_when || "") })]);
    if (ev.type === "say") return el("div", { class: `line ${ev.actor}` }, [
      el("div", { class: "who", text: ev.actor === "teacher" ? "учитель" : "вы" }),
      el("p", { text: plain(ev.text) })]);
    if (ev.type === "verdict") {
      const good = ev.verdict === "correct";
      return el("div", { class: "line system" }, [
        el("div", { class: "who" }, el("span", { class: good ? "verdict-good" : "verdict-bad", text: good ? "верно" : "неверно" })),
        el("p", { text: "вердикт ставит сервер" }),
        el("p", { class: "why", text: plain(ev.why) || "" })]);
    }
    if (ev.type === "node") return el("div", { class: "line system" }, [
      el("div", { class: "who", text: "в граф" }), el("p", { text: ev.title || ev.node_id })]);
    if (ev.type === "sidechat") return el("div", { class: "line system" }, [
      el("div", { class: "who", text: "на полях" }), el("p", { text: `«${ev.quote}» — ${ev.question}` })]);
    if (ev.type === "tool_denied") return el("div", { class: "line system" }, [
      el("div", { class: "who verdict-bad", text: "отказано" }), el("p", { text: `${ev.tool}: ${ev.why}` })]);
    if (ev.type === "turn_stopped") return el("div", { class: "line system" }, [
      el("div", { class: "who", text: "стоп" }), el("p", { text: `раунд ${ev.round} остановлен` })]);
    return null;
  }

  // Практика — не повтор урока: берём узел, даём новый вопрос, разбираем после ответа.
  function viewPractice() {
    const node = D.nodes.find((n) => n.kind === "concept") || D.nodes[0];
    const q = D.checks[0];
    const cues = D.cards.slice(0, 3);
    return [
      ...head("практика", node ? node.title : "Узел", "Тот же навык на новом материале: учитель молчит, пока ты не попросишь."),
      el("div", { class: "row", style: "margin-block-end:18px" }, [
        el("button", { class: "btn", type: "button", text: "← Очередь", onclick: () => go("list") }),
        el("button", { class: "btn", type: "button", text: "К уроку", onclick: () => go("lesson") }),
        el("span", { class: "kicker", text: "прогон 2 из 3 · 4:00" }),
      ]),
      el("div", { class: "line" }, [
        el("div", { class: "who", text: "вопрос" }),
        el("div", {}, [
          el("div", { class: "check" }, [
            el("h3", { text: q ? plain(q.prompt) : "Сформулируй вопрос сам" }),
            el("textarea", { rows: "4", placeholder: "Ответ без подсказок…", "aria-label": "Ответ в прогоне" }),
            el("div", { class: "row" }, [
              el("button", { class: "btn btn-primary", type: "button", text: "Закончить и разобрать" }),
              el("button", { class: "btn", type: "button", text: "Попросить подсказку" }),
              el("kbd", { text: "⌘↵" }),
            ]),
          ]),
        ]),
      ]),
      el("div", { class: "line system" }, [
        el("div", { class: "who", text: "после ответа" }),
        el("p", { text: "Разбор открывается только после твоего ответа: опоры, где махнулся, что сказать в следующий раз." }),
      ]),
      el("h2", { class: "spread-h", style: "margin-block-start:26px", text: "Опоры этого узла" }),
      el("ul", { class: "phases" }, cues.map((c) => el("li", { "data-on": "1", text: c.cue }))),
      el("div", { class: "row", style: "margin-block-start:20px" }, [
        el("button", { class: "btn", type: "button", text: "Ещё прогон", onclick: () => go("practice") }),
        el("button", { class: "btn", type: "button", text: "В повторения", onclick: () => go("reviews") }),
      ]),
    ];
  }

  function viewLesson(kind) {
    const aim = D.feed.find((f) => f.type === "aim");
    const title = (D.sessions[0] || {}).title || "Урок";
    const open = D.checks.find((c) => !c.verdict) || D.checks[0];
    // цель уже в шапке разворота — в ленте она дублировалась
    const body = D.feed.filter((f) => f.type !== "aim").map(lessonLine).filter(Boolean);
    const check = open ? el("div", { class: "line" }, [
      el("div", { class: "who", text: "проверка" }),
      el("div", {}, [
        el("div", { class: "check" }, [
          el("h3", { text: open.prompt }),
          open.options.length ? el("div", {}, open.options.map((o, i) => el("div", { class: "opt" }, [
            el("i", { text: "abcd"[i] || "•" }),
            el("button", { type: "button", text: typeof o === "string" ? o : (o.text || JSON.stringify(o)) }),
          ]))) : null,
          el("label", { class: "row", style: "margin-block-start:14px; width:100%" }, [
            el("span", { class: "kicker", text: "свой ответ" }),
            el("textarea", { rows: "3", placeholder: "Ответь своими словами…", "aria-label": "Ответ на проверку" }),
          ]),
          el("div", { class: "row" }, [
            el("button", { class: "btn btn-primary", type: "button", text: "Отправить ответ" }),
            el("kbd", { text: "⌘↵" }),
            el("span", { class: "kicker", text: "вердикт ставит сервер" }),
          ]),
        ]),
      ]),
    ]) : null;

    return [
      ...head(kind === "practice" ? "практика" : "урок", title, aim ? aim.aim : null),
      el("div", { class: "row", style: "margin-block-end:18px" }, [
        el("button", { class: "btn", type: "button", text: "← Очередь", onclick: () => go("list") }),
        el("button", { class: "btn", type: "button", text: kind === "practice" ? "К уроку" : "К практике", onclick: () => go(kind === "practice" ? "lesson" : "practice") }),
      ]),
      el("section", { "aria-label": "Лента урока" }, body.concat(check ? [check] : [])),
    ];
  }

  function viewGraph() {
    if (!D.nodes.length) return [empty("граф пуст")];
    const xs = D.nodes.map((n) => n.x), ys = D.nodes.map((n) => n.y);
    const pad = 90;
    const vb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2];
    const byId = Object.fromEntries(D.nodes.map((n) => [n.id, n]));
    // Подпись должна оставаться ≥13 CSS px после вписывания viewBox: масштаб считаем по реальной ширине.
    const w = Math.max(480, spread.clientWidth - 88);
    const px = w / vb[2];
    const fs = Math.min(34, Math.round(13 / Math.min(px, 1)));
    const deg = D.nodes.reduce((m, n) => ({ ...m, [n.id]: 0 }), {});
    for (const e of D.edges) { deg[e.from] = (deg[e.from] || 0) + 1; deg[e.to] = (deg[e.to] || 0) + 1; }
    const labelled = new Set([...D.nodes].sort((a, b) => (deg[b.id] || 0) - (deg[a.id] || 0)).slice(0, 9).map((n) => n.id));
    const s = svg("svg", { class: "map", viewBox: vb.join(" "), role: "img", "aria-label": "Граф знаний" });
    for (const e of D.edges) {
      const a = byId[e.from], b = byId[e.to];
      if (!a || !b) continue;
      s.append(svg("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: "#2a333c", "stroke-width": 1 }));
    }
    for (const n of D.nodes) {
      const g = svg("g", {});
      const r = n.kind === "goal" || n.kind === "aim" ? 9 : n.kind === "concept" ? 6 : 5;
      g.append(svg("circle", { cx: n.x, cy: n.y, r, fill: KIND[n.kind] || "#8b949b" }));
      if (labelled.has(n.id)) {
        const label = n.title.length > 28 ? n.title.slice(0, 27) + "…" : n.title;
        const attrs = { x: n.x + r + 6, y: n.y + 4, "font-size": fs, "font-family": "Inter, sans-serif" };
        const bg = svg("text", { ...attrs, fill: "none", stroke: "#0f1318", "stroke-width": 4, "stroke-linejoin": "round" });
        const t = svg("text", { ...attrs, fill: "#ece9e3" });
        bg.textContent = label; t.textContent = label;
        g.append(bg, t);
      }
      s.append(g);
    }
    const sel = D.nodes.find((n) => n.kind === "concept");
    return [
      ...head("карта", "Граф знаний", "Каждый узел — то, что ты уже можешь объяснить; связь — то, что держит это вместе."),
      el("div", { class: "mapwrap" }, [
        s,
        el("div", { class: "legend" }, Object.entries(KIND).map(([k, c]) => el("span", {}, [el("i", { style: `background:${c}` }), k]))),
      ]),
      el("h2", { class: "spread-h", style: "margin-block-start:28px", text: sel ? sel.title : "узел" }),
      el("p", { class: "dedication", text: (sel && sel.summary) || "" }),
      el("div", { class: "row" }, [
        el("button", { class: "btn btn-primary", type: "button", text: "Практиковать этот узел", onclick: () => go("practice") }),
        el("button", { class: "btn", type: "button", text: "Найти", }),
      ]),
    ];
  }

  function viewReviews() {
    if (!D.cards.length) return [empty("нет карточек")];
    const c = D.cards[0];
    return [
      ...head("повторение", "Сегодня", "Карточка приходит, когда устойчивость на исходе. Оценку помнишь ты — интервал считает FSRS."),
      el("div", { class: "card" }, [
        el("p", { class: "kicker", text: (c.deck || "колода") + " · " + (c.result || "первый показ") }),
        el("p", { class: "cue", text: c.cue }),
        el("textarea", { rows: "3", placeholder: "Вспомни, не подглядывая…", "aria-label": "Ответ на карточку" }),
        el("div", { class: "row" }, el("button", { class: "btn btn-primary", type: "button", text: "Показать ответ" })),
        el("hr", { class: "rule" }),
        el("div", { class: "scale" }, [
          el("div", { class: "lab" }, [el("span", { text: "не вспомнил" }), el("span", { text: "вспомнил с трудом" }), el("span", { text: "сразу" })]),
          el("input", { type: "range", min: "1", max: "4", value: "2", "aria-label": "Насколько вспомнилось" }),
        ]),
        el("div", { class: "row" }, [
          el("button", { class: "btn", type: "button", text: "Ещё раз позже" }),
          el("button", { class: "btn btn-primary", type: "button", text: "Записать" }),
          el("span", { class: "kicker", text: "следующий показ считает FSRS" }),
        ]),
      ]),
      el("p", { class: "kicker", style: "margin-block-start:18px", text: `в очереди ${D.cards.length} карточек` }),
    ];
  }

  function viewDecks() {
    if (!D.decks.length) return [empty("нет колод")];
    return [
      ...head("колоды", "Что откладывать", "Колода — способ собрать карточки вокруг одного узла, а не ещё одна папка."),
      el("table", { class: "bib" }, [
        el("thead", {}, el("tr", {}, [el("th", { text: "Колода" }), el("th", { text: "Карточек" }), el("th", { text: "Ближайший показ" })])),
        el("tbody", {}, D.decks.map((d) => el("tr", {}, [
          el("td", { class: "t" }, el("button", { type: "button", text: d.title, onclick: () => go("reviews") })),
          el("td", { class: "m", text: String(d.cards) }),
          el("td", { class: "m", text: "сегодня" }),
        ]))),
      ]),
      el("div", { class: "row" }, el("button", { class: "btn btn-primary", type: "button", text: "Новая колода" })),
    ];
  }

  function viewSettings() {
    const groups = [
      ["Модель", [
        ["Адрес сервера", "OpenAI-совместимый /v1. Ключ остаётся на сервере.", el("input", { type: "text", value: "http://192.168.1.114:8000" })],
        ["Модель", "Она же пишет урок и объяснения.", el("input", { type: "text", value: "Qwen3.8-Flash-Next-NVFP4" })],
        ["Рассуждение", "Думает вслух перед ответом — дольше, точнее.", el("select", {}, [el("option", { text: "выключено" }), el("option", { text: "включено" })])],
        ["Проверить", "Один тестовый запрос, чтобы не гадать.", el("div", { class: "row", style: "margin:0" }, [el("button", { class: "btn", type: "button", text: "Тест соединения" }), el("span", { class: "kicker", text: "755 мс" })])],
      ]],
      ["Внешний вид", [
        ["Тема", "Тёмные чернила по умолчанию.", el("div", { class: "seg" }, ["чернила", "бумага", "сепия"].map((t, i) => el("button", { type: "button", "aria-pressed": i === 0 ? "true" : "false", text: t })))],
        ["Язык", "Строки интерфейса и ответы учителя.", el("div", { class: "seg" }, [el("button", { type: "button", "aria-pressed": "true", text: "ru" }), el("button", { type: "button", "aria-pressed": "false", text: "en" })],)],
        ["Плотность", "Компактно — 12 рядов на экран.", el("select", {}, [el("option", { text: "обычно" }), el("option", { text: "компактно" })])],
      ]],
      ["Повторения", [
        ["Новых в день", "Сколько карточек выпускать.", el("input", { type: "text", value: "20", inputmode: "numeric" })],
        ["Максимум повторений", "Потолок на день, чтобы не тонуло.", el("input", { type: "text", value: "60", inputmode: "numeric" })],
      ]],
      ["Приватность", [
        ["Ключ доступа", el("span", {}), el("div", { class: "row", style: "margin:0" }, [el("span", { class: "kicker", text: "не задан · вход по loopback" }), el("button", { class: "btn", type: "button", text: "Задать" })])],
        ["Журнал", "Промты и ответы на диске.", el("div", { class: "row", style: "margin:0" }, [el("button", { class: "btn", type: "button", text: "Показать" }), el("button", { class: "btn", type: "button", text: "Очистить" })])],
      ]],
      ["Данные", [
        ["Папка данных", "SQLite + файлы уроков.", el("input", { type: "text", value: "~/CODE/learntogether/data" })],
        ["Бэкап", "Копия базы и файлов уроков.", el("div", { class: "row", style: "margin:0" }, [el("button", { class: "btn", type: "button", text: "Выгрузить" }), el("span", { class: "kicker", text: "последний: 12m" })])],
      ]],
    ];
    let open = 0;
    const nav = el("nav", { "aria-label": "Разделы настроек" });
    const body = el("div", {});
    const paint = () => {
      nav.replaceChildren(...groups.map(([name], i) => el("button", {
        type: "button", "aria-current": i === open ? "true" : null, text: name, onclick: () => { open = i; paint(); },
      })));
      const [name, rows] = groups[open];
      body.replaceChildren(
        el("h1", { class: "title", style: "font-size:28px", text: name }),
        ...rows.map(([label, hint, control]) => el("div", { class: "field" }, [
          el("div", { class: "lbl" }, [label, hint ? el("small", { text: hint }) : null]),
          el("div", {}, control),
        ])),
        el("div", { class: "row", style: "margin-block-start:20px" }, [
          el("button", { class: "btn", type: "button", text: "Отмена", onclick: () => go("list") }),
          el("button", { class: "btn btn-primary", type: "button", text: "Сохранить" }),
        ]),
      );
    };
    paint();
    return [el("div", { class: "settings" }, [nav, body])];
  }

  // ---------- поле заметок ----------
  function buildMargin(route) {
    const out = [];
    const aim = D.feed.find((f) => f.type === "aim");
    if (route === "list") {
      out.push(note("Откуда цифры", [kv([["сессий", D.sessions.length], ["ждут ответа", D.sessions.filter((s) => s.waiting).length], ["узлов", D.nodes.length], ["рёбер", D.edges.length], ["карточек", D.cards.length]])]));
      out.push(note("Как читать", [el("p", { text: "№ — порядок по активности. Жёлтое «ждёт ответа» — проверка без вердикта, поднимается наверх." })]));
    } else if (route === "lesson" || route === "practice") {
      out.push(note("Цель", [el("p", { text: aim ? aim.aim : "—" })]));
      out.push(note("Готов, когда", [el("p", { text: aim ? aim.ready_when : "—" })]));
      const on = route === "practice" ? 2 : 1;
      out.push(note("Фаза", [el("ul", { class: "phases" }, PHASES.map(([p, ru], i) => el("li", { "data-on": i === on ? "1" : "0", text: ru })))]));
      out.push(note("Узлы урока", [el("ul", { class: "phases" }, D.feed.filter((f) => f.type === "node").map((n) => el("li", { "data-on": "1", text: n.title || n.node_id })))]));
      out.push(note("Проверки", [kv([["поставил сервер", D.checks.filter((c) => c.verdict).length], ["ждут ответа", D.checks.filter((c) => !c.verdict).length]])]));
      out.push(note("Расход", [kv([["вход", "3 192 ток."], ["выход", "1 992 ток."], ["оценка", "0,41 ₽"]]), el("p", { text: "Считано из usage последнего ответа модели." })]));
    } else if (route === "graph") {
      const byKind = D.nodes.reduce((a, n) => ({ ...a, [n.kind]: (a[n.kind] || 0) + 1 }), {});
      out.push(note("Состав", [kv(Object.entries(byKind))]));
      out.push(note("Оценки", [kv([["с оценкой", D.nodes.filter((n) => n.rating).length], ["без оценки", D.nodes.filter((n) => !n.rating).length]])]));
      out.push(note("Управление", [el("p", { text: "Колесо — масштаб · перетаскивание — сдвиг · клик — узел в док." })]));
    } else if (route === "reviews" || route === "decks") {
      out.push(note("Очередь", [kv([["карточек", D.cards.length], ["колод", D.decks.length], ["показан сегодня", 3]])]));
      out.push(note("Интервал", [el("p", { text: "Вердикт ставит сервер. FSRS хранит шаг, устойчивость и сложность на карточке." })]));
    } else if (route === "settings") {
      out.push(note("Ключ", [el("p", { text: "Токен не уходит в браузер: экран знает только «задан / не задан»." })]));
      out.push(note("Применится", [el("p", { text: "Часть настроек применяется к следующему ответу, часть требует перезапуска сервера — это помечено в ряду." })]));
    }
    out.push(note("Тема и язык", [
      el("div", { class: "seg" }, ["чернила", "бумага", "сепия"].map((t, i) => el("button", { type: "button", "aria-pressed": i ? "false" : "true", text: t }))),
      el("div", { class: "seg" }, ["ru", "en"].map((l, i) => el("button", { type: "button", "aria-pressed": i ? "false" : "true", text: l }))),
    ]));
    margin.replaceChildren(...out);
  }

  // ---------- маршрутизация ----------
  const ROUTES = { list: viewList, lesson: () => viewLesson("teach"), practice: viewPractice, graph: viewGraph, reviews: viewReviews, decks: viewDecks, settings: viewSettings };
  function render() {
    const route = (location.hash || "#list").slice(1);
    const view = ROUTES[route] || viewList;
    chrome(route);
    const box = stateBox();
    spread.replaceChildren(el("div", { class: "fade" }, box ? [box] : view()));
    buildMargin(route);
    spread.scrollTo?.(0, 0);
  }
  addEventListener("hashchange", render);
  addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select")) return;
    if (e.key === "n") go("lesson");
    if (e.key === "Escape" && location.hash === "#settings") go("list");
    if (e.key === "?") document.getElementById("notes").open = !document.getElementById("notes").open;
  });
  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go)));
  render();
})();

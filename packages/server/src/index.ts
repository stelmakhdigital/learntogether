import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import {
  abandonRunningJobs,
  addPracticeNode,
  appendEvent,
  contradictionsOf,
  coverage,
  FEED_PAGE,
  getNodeByTitle,
  linkContradiction, activePreset, getFsrsSettings, headSeq, LEGACY_ID, listProviders, nodeFragments, providerKey, recordMaterial, saveProviders, setProviderKey, listPracticeNodes, removePracticeNode, claimQueuedJob, createCard, createDeck, deleteDeck, DEFAULT_DECK_ID, dueCardCount, dueCards, reviewQueueMeta, type ReviewWindow, ensureLesson, enqueueJob, finishJob, freshSession, getDeck, getLesson, getProvider, backupCopy, ImportError, importDump, schemaVersion, listJobs, reviewStats, getSetting, addChain, deleteSession, listDecks, listEvents, migrate, renameSession, nodeNeighbors, nodeObservations, openDb, savePositions, getNode, searchNodes, setModel, setProvider, setSetting, tailSeq, upsertNode, createRoadmap, listRoadmaps, renameRoadmap, deleteRoadmap, type Db, type ProviderConfig } from "@lth/data";
import { summarizeCalibration } from "@lth/domain";
import { capField, costFor, MODEL_FIELD_LIMITS, newId, outboundPlan, parseCardPairs, parseExtractedPairs, parseFsrsSettings, parseThemePresetList, PRESET_ID_RE, PRESET_LIMIT, PRESET_NAME_MAX, presetError, type Clock, type ProviderPreset } from "@lth/domain";
import { openaiCompatible, type ChatRequest, type Message, type Transport } from "@lth/models";
import {
  answerCheck,
  backgroundBriefing,
  carrySideChat,
  MATERIAL_LIMIT,
  OUTPUT_BRIEFING,
  readGraph, relayout,
  revealGradedKeys,
  runTurn,
  sideChat,
  teacherBriefing,
  transcriptMessages,
  TOOLS,
} from "./teach.ts";
import { buildDemo, parseDemoPayload } from "./demo.ts";
import { DEFAULT_PROMPTS, PROMPT_ROLES, promptFor, PROMPT_MAX, setPromptOverride, type PromptRole } from "./teach/prompts.ts";
import { contextFor, installPlugin, pluginContributions, removePlugin, runPluginTool, scanPlugins, type Plugin } from "./plugins.ts";
import { answerReview } from "./teach/review.ts";
import { fileURLToPath } from "node:url";
import { resolve as pathResolve } from "node:path";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

/** Which job asks for a model. The evaluator grades against the reference and
 * needs no strength; the teacher carries the lesson and the user picks it. */
export type ModelRole = "teacher" | "cheap";

export type ServerOptions = {
  /** Where the base lives; ":memory:" for tests. */
  dbFile: string;
  /** Static UI build to serve; absent while developing against the vite dev server. */
  uiDist?: string;
  /**
   * Access token required on every /v1 call. `null` turns auth off entirely —
   * honest only because the server binds to 127.0.0.1; anything else keeps a
   * token (generated when omitted). */
  token?: string | null;
  /** Migrations folder; default is the one shipped next to the sources. */
  migrations?: string;
  /** The teacher transport; absent means /turn answers 503 until configured. */
  transport?: Transport;
  /** Clock behind due dates — tests stand time forward without waiting. */
  now?: Clock;
  /** How a saved provider setting becomes a transport; tests stand a fake here. */
  makeTransport?: (config: ProviderConfig) => Transport;
  /** Where plugin directories live; default: a plugins folder next to the database. */
  pluginsDir?: string;
  log?: boolean;
};

export type RunningServer = {
  app: FastifyInstance;
  db: Db;
  /** Empty string means auth is off (loopback dev). */
  token: string;
  /** Bind only to loopback; the app never opens itself to the network. */
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
};

const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

declare const __APP_VERSION__: string | undefined;

/** The app's own number, stamped by the release bundle (`LTH_VERSION` in
 * scripts/dist.mjs). Under a plain `node` run the define is absent, and the
 * answer says so — a dev build claiming a shipped version is how a person
 * ends up trusting a number that never existed. */
export const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0-dev";



export function startServer(options: ServerOptions): RunningServer {
  const db = openDb(options.dbFile);
  migrate(db, options.migrations ?? MIGRATIONS, options.dbFile);
  // Empty token means auth is off; honest only because the server binds to loopback.
  const token = options.token === null ? "" : (options.token ?? randomBytes(24).toString("base64url"));

  const app = Fastify({ logger: options.log ?? false });

  // Plugins re-register on sight: their tools join the registry under the
  // plugin capability and vanish with the directory. Collisions with core
  // tools lose on the plugin side — the method outranks the extension.
  const pluginsDir =
    options.pluginsDir ?? (options.dbFile === ":memory:" ? join(process.cwd(), "plugins") : join(dirname(options.dbFile), "plugins"));
  let loadedPlugins: Plugin[] = [];
  function syncPlugins(): Plugin[] {
    for (const [name, tool] of Object.entries(TOOLS)) {
      if (tool.capability === "plugin") delete TOOLS[name];
    }
    loadedPlugins = scanPlugins(pluginsDir);
    for (const plugin of loadedPlugins) {
      const toolName = plugin.manifest.tool.name;
      if (TOOLS[toolName] !== undefined) continue;
      TOOLS[toolName] = {
        capability: "plugin",
        description: plugin.manifest.tool.description.ru || plugin.manifest.tool.name,
        parameters: plugin.manifest.tool.parameters,
        run: async (db, sessionId, args) => {
          const lesson = getLesson(db, sessionId);
          const session = db.prepare("select title from session where id = ?").get(sessionId) as
            | { title: string }
            | undefined;
          const ctx = contextFor(plugin.manifest.requires, {
            phase: lesson.phase,
            aim: lesson.aim,
            sessionTitle: session?.title ?? "",
          });
          return runPluginTool(plugin, args, ctx);
        },
      };
    }
    return loadedPlugins;
  }
  syncPlugins();

  const buildTransport = (c: ProviderConfig): Transport =>
    (options.makeTransport ?? ((x) => openaiCompatible({ baseUrl: x.base, model: x.model, ...(x.apiKey === "" ? {} : { apiKey: x.apiKey }) })))(c);

  // One answer to «what does the app call now»: the active preset (D-006), with
  // the single saved provider still answering until a list is saved. Cost lines
  // and model lists read the same thing the transport does — a price next to a
  // different endpoint than the one used is a wrong number on screen.
  function activeTransportConfig(): ProviderConfig | null {
    const preset = activePreset(db);
    if (preset === null) return getProvider(db);
    return presetConfig(preset);
  }

  // Any preset answers as a transport config, not only the active one: a
  // lesson may name its brain, and the price line must come from the preset
  // actually called, not from whatever is active today.
  function presetConfig(preset: ProviderPreset): ProviderConfig {
    return {
      base: preset.base,
      model: preset.model,
      cheap: preset.cheap,
      apiKey: providerKey(db, preset.id),
      priceIn: preset.priceIn,
      priceOut: preset.priceOut,
    };
  }

  function presetConfigById(id: string): ProviderConfig | null {
    const preset = listProviders(db).presets.find((p) => p.id === id);
    return preset === undefined ? null : presetConfig(preset);
  }

  // The teacher is either wired at start (tests, dev) or built from the saved
  // provider setting; the setting wins nothing — an explicit transport does.
  function resolveTransport(role: ModelRole = "teacher", modelOverride?: string, presetOverride?: string): Transport | undefined {
    if (options.transport !== undefined) return options.transport;
    // a named preset wins over the active one; a preset that no longer exists
    // falls back, it must not silence the lesson
    let provider = presetOverride !== undefined && presetOverride !== "" ? presetConfigById(presetOverride) : null;
    if (provider === null) provider = activeTransportConfig();
    if (provider === null) return undefined;
    let effective = role === "cheap" && provider.cheap !== "" ? { ...provider, model: provider.cheap } : provider;
    if (role === "teacher" && modelOverride !== undefined && modelOverride !== "") effective = { ...effective, model: modelOverride };
    return buildTransport(effective);
  }

  // the config a turn will actually be billed against: the lesson's preset if
  // it names a live one, the active preset otherwise
  function turnPricing(presetId: string | null): ProviderConfig | null {
    return presetId !== null && presetId !== "" ? presetConfigById(presetId) ?? activeTransportConfig() : activeTransportConfig();
  }
  app.addHook("onRequest", async (request, reply) => {
    if (token === "") return; // loopback dev: the person at this keyboard is the boundary
    if (!request.url.startsWith("/v1/")) return;
    if (request.headers.authorization !== `Bearer ${token}`) {
      await reply.code(401).send({ error: "нужен токен доступа", code: "token_needed" });
    }
  });

  // The screen names a version and a schema: a copy of the base and a file from
  // «another machine» both mean something only against a named version.
  app.get("/health", () => ({ ok: true, version: APP_VERSION, schema: schemaVersion(db) }));

  if (options.uiDist !== undefined) {
    // Fastify defers plugin registration until listen: sync call, async effect.
    app.register(fastifyStatic, { root: pathResolve(options.uiDist) });
    app.setNotFoundHandler((request, reply) => {
      const url = (request.url.split("?")[0] ?? "/").split("#")[0] ?? "/";
      if (url.startsWith("/v1/")) {
        void reply.code(404).send({ error: "нет такого маршрута", code: "not_found" });
        return;
      }
      // Хеш в имени ассета — это и есть версия сборки. Отдать на удалённый
      // файл документ нельзя: хук ниже помечает /assets/* как immutable, и
      // браузер хранит этот HTML под именем несуществующего скрипта год,
      // то есть вкладка навсегда остаётся на «старом интерфейсе».
      if (url.startsWith("/assets/")) {
        void reply.code(404).send({ error: "нет такого файла", code: "not_found" });
        return;
      }
      void reply.sendFile("index.html");
    });
    /* Политика кэша статки. index.html меняет содержимое вместе со сборкой, не
       меняя имени, — кэш на нём и есть «в двух браузерах разный интерфейс»:
       вкладка, открытая вчера, продолжает крутить вчерашний документ. Файлы из
       assets носят хеш в имени, и их наоборот можно держать вечно. Хук здесь, а
       не в setHeaders: статический плагин перетирает заголовки своими. */
    app.addHook("onSend", (request, reply, payload, done) => {
      const url = (request.url.split("?")[0] ?? "/").split("#")[0] ?? "/";
      if (url.startsWith("/v1/") || reply.statusCode >= 400) {
        // на ошибке кэш не навешиваем: 404 с immutable жил бы в браузере год
        done(null, payload);
        return;
      }
      const last = url.slice(url.lastIndexOf("/") + 1);
      // документа без расширения не бывает: маршрут без точки — это SPA, то
      // есть index.html, и кэш на нём запрещён так же, как на самом index.html
      if (url === "/" || url.endsWith(".html") || !last.includes(".")) {
        reply.header("Cache-Control", "no-store");
      } else if (url.startsWith("/assets/")) {
        reply.header("Cache-Control", "public, max-age=31536000, immutable");
      }
      done(null, payload);
    });
  }

  app.post("/v1/sessions", async (request, reply) => {
    const body = request.body as { title?: unknown; kind?: unknown } | null;
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (title === "") {
      return await reply.code(400).send({ error: "название не может быть пустым", code: "title_empty" });
    }
    const kind = body?.kind === "practice" ? ("practice" as const) : ("teach" as const);
    const session = freshSession(db, title.slice(0, 200));
    ensureLesson(db, session.id, undefined, kind);
    return await reply.code(201).send(session);
  });

  // The list carries what the sidebar needs: phase, whether a check waits
  // for an answer, and last activity — the client must not fetch every
  // transcript to know any of that. Most-recently-active first.
  app.get("/v1/sessions", () =>
    db.prepare(`
      select s.id, s.title, s.created_at,
        coalesce(l.phase, 'start') as phase,
        coalesce(l.kind, 'teach') as kind,
        coalesce((select max(e.created_at) from event e where e.session_id = s.id), s.created_at) as updated_at,
        exists (select 1 from check_item c where c.session_id = s.id and c.verdict is null) as waiting
      from session s left join lesson l on l.session_id = s.id
      order by updated_at desc
    `).all(),
  );

  app.get<{ Params: { id: string } }>("/v1/sessions/:id", async (request, reply) => {
    const session = db.prepare("select id, title, created_at from session where id = ?").get(request.params.id) as
      | { id: string; title: string; created_at: string }
      | undefined;
    if (!session) return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
    return { session, lesson: ensureLesson(db, request.params.id) };
  });

  app.patch<{ Params: { id: string }; Body: { title?: unknown } }>("/v1/sessions/:id", async (request, reply) => {
    const title = typeof request.body?.title === "string" ? capField(request.body.title.trim(), 200) : "";
    if (title === "") return await reply.code(400).send({ error: "имя не может быть пустым", code: "title_empty" });
    if (db.prepare("select 1 from session where id = ?").get(request.params.id) === undefined) {
      return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
    }
    renameSession(db, request.params.id, title);
    return await reply.send({ ok: true });
  });

  app.delete<{ Params: { id: string } }>("/v1/sessions/:id", async (request, reply) => {
    if (inFlight.has(request.params.id)) {
      return await reply.code(409).send({ error: "урок идёт — дождитесь остановки", code: "lesson_running" });
    }
    if (db.prepare("select 1 from session where id = ?").get(request.params.id) === undefined) {
      return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
    }
    deleteSession(db, request.params.id);
    return await reply.send({ ok: true });
  });

  /**
   * Reading a transcript has three modes, and the screen picks one (docs/architecture.md):
   * `?last` opens at the end of the lesson, `?afterSeq=` follows the tail, `?beforeSeq=`
   * pages backwards. `head`/`tail` tell the reader whether it is holding everything.
   * Opening without parameters returns the tail — the oldest events are the least
   * useful ones, and a lesson longer than a page used to lose its ending entirely.
   */
  app.get<{ Params: { id: string }; Querystring: { afterSeq?: string; beforeSeq?: string; last?: string } }>(
    "/v1/sessions/:id/events",
    async (request, reply) => {
      const known = db.prepare("select id from session where id = ?").get(request.params.id);
      if (!known) return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
      const sessionId = request.params.id;
      const afterSeq = Number(request.query.afterSeq) || 0;
      const beforeSeq = Number(request.query.beforeSeq) || 0;
      // beforeSeq alone means «the page before this one»; afterSeq alone means
      // «everything since I looked»; neither means «open the lesson at its end».
      const wantLast = request.query.last !== undefined || beforeSeq > 0 || (afterSeq === 0 && beforeSeq === 0);
      const events = wantLast
        ? listEvents(db, sessionId, { last: true, limit: FEED_PAGE, ...(beforeSeq > 0 ? { beforeSeq } : {}) })
        : listEvents(db, sessionId, { afterSeq, limit: FEED_PAGE });
      // Old verdicts never carried the key; the graded card still has to show it.
      const shown = revealGradedKeys(db, events);
      const head = headSeq(db, sessionId);
      return {
        events: shown,
        tail: tailSeq(db, sessionId),
        head,
        // A page is not the whole lesson: the screen has to say so out loud.
        truncated: (shown[0]?.seq ?? head) > head,
      };
    },
  );

  app.post<{ Params: { id: string } }>("/v1/sessions/:id/say", async (request, reply) => {
    const known = db.prepare("select id from session where id = ?").get(request.params.id);
    if (!known) return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
    const body = request.body as { text?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (text === "") return await reply.code(400).send({ error: "пустое сообщение", code: "empty_say" });
    const event = appendEvent(db, {
      sessionId: request.params.id,
      type: "say",
      actor: "learner",
      payload: { text: text.slice(0, 20_000) },
    });
    return await reply.code(201).send({ seq: event.seq });
  });

  // The learner owns the data: one call, whole database as JSON. Keys and
  // provider secrets are not in the tables — the setting table rides, but the
  // provider value is stripped: an export must never carry a key home.
  app.get("/v1/export", (_request, reply) => {
    const tables = ["session", "event", "node", "edge", "lesson", "check_item", "card", "deck", "layout", "job", "setting"];
    const dump: Record<string, unknown> = { app: "learntogether", schema: schemaVersion(db), exported_at: new Date().toISOString() };
    for (const table of tables) {
      const rows = db.prepare(`select * from ${table}`).all() as Record<string, unknown>[];
      dump[table] =
        table === "setting"
          ? rows
              .filter((row) => row["key"] !== "provider" && !String(row["key"]).startsWith("provider.key."))
              .map((row) => ({ key: row["key"], value: row["value"] }))
          : rows;
    }
    reply.type("application/json");
    return dump;
  });

  // ?dry=1 answers «what would this file add» and writes nothing: a person
  // reads the count before the base changes, not after.
  app.post<{ Querystring: { dry?: string } }>("/v1/import", async (request, reply) => {
    try {
      const dry = request.query.dry === "1";
      // Writing somebody else's file into the base is the one act on this screen
      // that cannot be undone by pressing the same button again — so the base is
      // copied first, and the copy's path is named on the screen.
      const backup = dry ? null : backupCopy(options.dbFile, "before-import");
      const result = importDump(db, request.body, { dryRun: dry });
      return await reply.send({ ...result, backup });
    } catch (error) {
      if (error instanceof ImportError) {
        return await reply.code(400).send({ error: error.message, code: error.code });
      }
      return await reply.code(400).send({ error: error instanceof Error ? error.message : String(error), code: "import_bad" });
    }
  });

  app.get("/v1/plugins", () => ({
    dir: pluginsDir,
    plugins: syncPlugins().map((p) => ({
      name: p.manifest.name,
      version: p.manifest.version,
      description: p.manifest.description,
      tool: p.manifest.tool.name,
      requires: p.manifest.requires,
      commit: p.commit,
    })),
  }));
  app.post<{ Body: { url?: unknown } }>("/v1/plugins/install", async (request, reply) => {
    const url = typeof request.body?.url === "string" ? request.body.url.trim() : "";
    if (url === "") return reply.code(400).send({ error: "нужен git-адрес плагина", code: "plugin_url" });
    try {
      const plugin = await installPlugin(pluginsDir, url);
      syncPlugins();
      return { plugin: { name: plugin.manifest.name, commit: plugin.commit } };
    } catch (error) {
      return reply.code(400).send({ error: String(error instanceof Error ? error.message : error), code: "plugin_install" });
    }
  });
  app.delete<{ Params: { name: string } }>("/v1/plugins/:name", (request, reply) => {
    const plugin = loadedPlugins.find((p) => p.manifest.name === request.params.name);
    if (plugin === undefined) return reply.code(404).send({ error: "нет такого плагина", code: "no_plugin" });
    removePlugin(plugin);
    syncPlugins();
    return { ok: true };
  });

  // A PDF arrives as bytes: text is what the lesson can teach over, a scan
  // without a text layer names itself a scan instead of posing as material.
  app.addContentTypeParser("application/pdf", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  app.addContentTypeParser(/\baudio\//, { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  app.post<{ Params: { id: string }; Querystring: { name?: string } }>(
    "/v1/sessions/:id/material/pdf",
    async (request, reply) => {
      const body: unknown = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return await reply.code(400).send({ error: "нужно тело PDF", code: "pdf_needed" });
      }
      if (body.length > 20_000_000) return await reply.code(413).send({ error: "PDF больше 20 МБ", code: "pdf_too_large" });
      let pages: string[];
      try {
        const { PDFParse } = await import("pdf-parse");
        const parser = new PDFParse({ data: new Uint8Array(body) });
        const read = await parser.getText();
        await parser.destroy();
        pages = read.pages.map((page: { text: string }) => page.text);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return await reply.code(422).send({ error: `PDF не читается: ${why.slice(0, 160)}`, code: "pdf_unreadable" });
      }
      let text = pages.join("\n\n").replace(/\u0000/g, "").trim();
      if (text === "") {
        return await reply.code(422).send({ error: "в PDF нет текста — похоже на скан", code: "pdf_no_text" });
      }
      const truncated = text.length > MATERIAL_LIMIT;
      if (truncated) text = text.slice(0, MATERIAL_LIMIT);
      const rawName = typeof request.query.name === "string" ? request.query.name.trim() : "";
      const name = (rawName === "" ? "документ.pdf" : rawName).slice(0, 200);
      const seq = appendEvent(db, {
        sessionId: request.params.id,
        type: "material",
        actor: "learner",
        payload: { name, text, ...(truncated ? { truncated: true } : {}) },
      }).seq;
      const material = recordMaterial(db, { sessionId: request.params.id, seq, name, text });
      return await reply.send({ seq, truncated, fragments: material.fragments, capped: material.capped });
    },
  );

  // A learner's file becomes lesson material: kept whole in the transcript,
  // shown to the model by its head. Verdicts never come from material (M-02).
  app.post<{ Params: { id: string }; Body: { name?: unknown; text?: unknown } }>(
    "/v1/sessions/:id/material",
    (request, reply) => {
      const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
      const text = typeof request.body?.text === "string" ? request.body.text : "";
      if (name === "" || text.trim() === "") return reply.code(400).send({ error: "нужны имя файла и текст", code: "material_args" });
      if (text.length > MATERIAL_LIMIT)
        return reply.code(413).send({ error: `материал больше ${MATERIAL_LIMIT} знаков`, code: "file_too_large" });
      const seq = appendEvent(db, {
        sessionId: request.params.id,
        type: "material",
        actor: "learner",
        payload: { name: name.slice(0, 200), text },
      }).seq;
      const material = recordMaterial(db, { sessionId: request.params.id, seq, name: name.slice(0, 200), text });
      // The split is said out loud: a file that stopped at the cap has a tail
      // nobody can be marked covered for.
      return { seq, fragments: material.fragments, capped: material.capped };
    },
  );

  /** Coverage of lesson material, from the same rows the screen lists: the
   * number and the uncovered list cannot disagree with each other (M-17, M-18). */
  app.get<{ Params: { id: string } }>("/v1/sessions/:id/coverage", (request, reply) => {
    const known = db.prepare("select id from session where id = ?").get(request.params.id);
    if (!known) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
    return { materials: coverage(db, request.params.id) };
  });

  // A person may raise a conflict too — the same server function, the same rules
  // (M-21). What differs is only who typed it: the transcript says `learner`.
  app.post<{ Params: { id: string }; Body: { node?: unknown; other?: unknown; why?: unknown } }>(
    "/v1/sessions/:id/contradiction",
    (request, reply) => {
      const first = getNodeByTitle(db, typeof request.body?.node === "string" ? request.body.node : "");
      const second = getNodeByTitle(db, typeof request.body?.other === "string" ? request.body.other : "");
      const why = typeof request.body?.why === "string" ? request.body.why.trim().slice(0, 300) : "";
      if (first === undefined || second === undefined)
        return reply.code(400).send({ error: "обе позиции должны быть узлами графа", code: "contradiction_nodes" });
      if (why === "") return reply.code(400).send({ error: "противоречие без причины не заводится", code: "contradiction_why" });
      try {
        linkContradiction(db, { from: first.id, to: second.id, note: why });
      } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        return reply.code(409).send({ error: message, code: "contradiction_refused" });
      }
      const seq = appendEvent(db, {
        sessionId: request.params.id,
        type: "contradiction",
        actor: "learner",
        payload: { between: [first.title, second.title], why },
      }).seq;
      return { seq, between: [first.title, second.title] };
    },
  );

  // Chains: the reasoning the graph already carries. A conclusion is any node
  // others lean on or point at; its premises are the nodes that lean. Nothing
  // is invented here — the same edge table the map draws, read as sentences.
  app.get("/v1/chains", () => {
    const conclusions = db
      .prepare(
        `select n.id, n.title, n.kind, n.rating, n.created_at, n.summary, n.source_session, s.title as session_title
         from node n
         left join session s on s.id = n.source_session
         where exists (select 1 from edge e where e.to_node = n.id or e.from_node = n.id)
         order by n.created_at desc
         limit 500`,
      )
      .all() as {
      id: string;
      title: string;
      kind: string;
      rating: number;
      created_at: string;
      summary: string;
      source_session: string | null;
      session_title: string | null;
    }[];
    const premiseOf = db.prepare(
      `select o.id, o.title, o.kind, e.kind as link
       from edge e join node o on o.id = case when e.to_node = ? then e.from_node else e.to_node end
       where e.from_node = ? or e.to_node = ?
       limit 8`,
    );
    return {
      chains: conclusions.map((node) => ({
        node: { id: node.id, title: node.title, kind: node.kind, rating: node.rating, summary: node.summary },
        created: node.created_at,
        session: node.source_session === null ? null : { id: node.source_session, title: node.session_title ?? "" },
        premises: premiseOf.all(node.id, node.id, node.id) as { id: string; title: string; kind: string; link: string }[],
      })),
    };
  });

  // Учебные планы: цель + путь из рёбер requires. Прогресс не хранится —
  // статус шага выводится из FSRS-состояния узла при каждом чтении.
  app.get("/v1/roadmaps", () => ({ roadmaps: listRoadmaps(db) }));

  app.post<{ Body: { title?: unknown; goal?: unknown } }>("/v1/roadmaps", (request, reply) => {
    const title = typeof request.body?.title === "string" ? request.body.title.trim() : "";
    const goal = typeof request.body?.goal === "string" ? request.body.goal.trim() : "";
    if (title === "") return reply.code(400).send({ error: "название не может быть пустым", code: "title_empty" });
    const roadmap = createRoadmap(db, { title, goal });
    if (roadmap === undefined) return reply.code(404).send({ error: "цели нет в графе", code: "no_goal" });
    // создан ресурс — 201, как у уроков: один контракт на весь API (m-10)
    reply.code(201);
    return roadmap;
  });

  app.patch<{ Params: { id: string }; Body: { title?: unknown } }>("/v1/roadmaps/:id", (request, reply) => {
    const title = typeof request.body?.title === "string" ? request.body.title.trim() : "";
    if (title === "") return reply.code(400).send({ error: "название не может быть пустым", code: "title_empty" });
    if (!renameRoadmap(db, request.params.id, title)) return reply.code(404).send({ error: "плана нет", code: "no_roadmap" });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/v1/roadmaps/:id", (request) => ({
    ok: deleteRoadmap(db, request.params.id),
  }));

  app.get<{ Params: { id: string } }>("/v1/nodes/:id", (request, reply) => {
    const screen = nodeNeighbors(db, request.params.id);
    if (screen === null) return reply.code(404).send({ error: "no_such_node", code: "no_node" });
    const calibration = summarizeCalibration(nodeObservations(db, request.params.id));
    // «Чем подтверждено» includes material: the fragments this node vouches for
    // are listed so a person can check the coverage claim, not trust it.
    // The node names the lessons it was born in: the hover card answers
    // «where did this come from» without a click, and the link walks there.
    const seenIn = db
      .prepare(
        `select distinct j.id as id, s.title as title from (
           select e.session_id as id
           from event e
           where e.type = 'node' and json_extract(e.payload, '$.node_id') = ?
           union
           select nf.fragment_session as id
           from node_fragment nf
           where nf.node_id = ?
         ) j join session s on s.id = j.id
         order by title`,
      )
      .all(request.params.id, request.params.id) as { id: string; title: string }[];
    return {
      ...screen,
      calibration,
      seen_in: seenIn,
      fragments: nodeFragments(db, request.params.id),
      // An open conflict shows up where the node's own claims show up: the dock
      // names the reason and the other side (M-19), not a red badge without a word.
      contradictions: contradictionsOf(db, request.params.id),
    };
  });

  app.post<{ Params: { id: string }; Body: { quote?: unknown; question?: unknown } }>(
    "/v1/sessions/:id/sidechat",
    async (request, reply) => {
      const transport = resolveTransport();
      if (transport === undefined) return reply.code(503).send({ error: "модель не настроена", code: "no_model" });
      const quote = typeof request.body?.quote === "string" ? request.body.quote.trim() : "";
      const question = typeof request.body?.question === "string" ? request.body.question.trim() : "";
      if (quote === "" || question === "") return reply.code(400).send({ error: "нужны фрагмент и вопрос", code: "sidechat_args" });
      try {
        return await sideChat(db, transport, request.params.id, quote, question);
      } catch (error) {
        return reply.code(502).send({ error: String(error instanceof Error ? error.message : error), code: "provider_unreachable" });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { seq?: unknown } }>(
    "/v1/sessions/:id/sidechat/carry",
    (request, reply) => {
      const ok = carrySideChat(db, request.params.id, Number(request.body?.seq));
      return ok ? { ok: true } : reply.code(404).send({ error: "нет такого ответа side-chat", code: "no_sidechat" });
    },
  );

  app.get("/v1/settings/provider", () => {
    const provider = getProvider(db);
    if (provider === null) return { provider: null };
    // The key never rides the wire; presence is all a screen may show.
    return {
      provider: {
        base: provider.base,
        model: provider.model,
        cheap: provider.cheap,
        priceIn: provider.priceIn,
        priceOut: provider.priceOut,
        hasKey: provider.apiKey !== "",
      },
    };
  });

  app.put<{ Body: { base?: unknown; model?: unknown; apiKey?: unknown; cheap?: unknown; priceIn?: unknown; priceOut?: unknown } }>(
    "/v1/settings/provider",
    (request, reply) => {
      const base = typeof request.body?.base === "string" ? request.body.base.trim() : "";
      const model = typeof request.body?.model === "string" ? request.body.model.trim() : "";
      const apiKey = typeof request.body?.apiKey === "string" ? request.body.apiKey.trim() : "";
      if (base === "" || model === "") return reply.code(400).send({ error: "нужны адрес и модель", code: "provider_args" });
      if (!/^https?:\/\//.test(base)) return reply.code(400).send({ error: "адрес должен быть http(s)", code: "provider_args" });
      const previous = getProvider(db);
      const cheap = typeof request.body?.cheap === "string" ? request.body.cheap.trim() : "";
      const price = (value: unknown, keep: number): number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : keep;
      const saved: ProviderConfig = {
        base,
        model,
        apiKey: apiKey === "" && previous !== null ? previous.apiKey : apiKey,
        cheap: cheap === "" && previous !== null ? previous.cheap : cheap,
        priceIn: price(request.body?.priceIn, previous?.priceIn ?? 0),
        priceOut: price(request.body?.priceOut, previous?.priceOut ?? 0),
      };
      setProvider(db, saved);
      // Once a preset list exists it is the only thing a call is built from:
      // the old row keeps answering nothing unless the legacy preset is kept in
      // step. Writing one and reading the other is how a saved address silently
      // stops being the address in use.
      const list = listProviders(db);
      const legacy = list.presets.find((preset) => preset.id === LEGACY_ID);
      if (legacy !== undefined) {
        saveProviders(db, {
          ...list,
          presets: list.presets.map((preset) =>
            preset.id === LEGACY_ID ? { ...preset, base: saved.base, model: saved.model, cheap: saved.cheap, priceIn: saved.priceIn, priceOut: saved.priceOut } : preset,
          ),
        });
        setProviderKey(db, LEGACY_ID, saved.apiKey);
      }
      return {
        provider: {
          base,
          model,
          cheap: saved.cheap,
          priceIn: saved.priceIn,
          priceOut: saved.priceOut,
          hasKey: saved.apiKey !== "",
        },
      };
    },
  );

  app.post("/v1/settings/provider/test", async (_request, reply) => {
    const transport = resolveTransport();
    if (transport === undefined) return reply.code(503).send({ error: "провайдер не настроен", code: "no_provider" });
    try {
      const reply_ = await transport.chat({ messages: [{ role: "user", content: "ping" }], tools: [] });
      return { ok: true, stop: reply_.stop };
    } catch (error) {
      return reply.code(502).send({ ok: false, error: String(error instanceof Error ? error.message : error), code: "provider_unreachable" });
    }
  });

  // Presets (D-006): named endpoints kept side by side, one active. A key never
  // rides the wire in either direction — presence is all a screen may show, and
  // an empty field keeps the stored key (clearing is its own explicit act).
  const presetView = (preset: ProviderPreset) => ({
    ...preset,
    hasKey: providerKey(db, preset.id) !== "",
  });

  app.get("/v1/providers", () => {
    const list = listProviders(db);
    return { active: list.active, presets: list.presets.map(presetView) };
  });

  app.put<{ Body: { active?: unknown; presets?: unknown } }>("/v1/providers", (request, reply) => {
    const incoming = Array.isArray(request.body?.presets) ? request.body.presets : null;
    if (incoming === null) return reply.code(400).send({ error: "нужен список пресетов", code: "preset_args" });
    if (incoming.length > PRESET_LIMIT)
      return reply.code(400).send({ error: `держим ${PRESET_LIMIT} пресетов`, code: "preset_limit" });
    const before = listProviders(db);
    const kept: ProviderPreset[] = [];
    for (const raw of incoming) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as Record<string, unknown>;
      const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
      const id = typeof r.id === "string" && PRESET_ID_RE.test(r.id) ? r.id : newId("prv");
      const draft = { name: text(r.name, PRESET_NAME_MAX), base: text(r.base, 400), model: text(r.model, 200) };
      const bad = presetError(draft);
      if (bad !== null) return reply.code(400).send({ error: `пресет: не указан ${bad}`, code: `preset_${bad}` });
      const price = (value: unknown, keep: number): number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : keep;
      const previous = before.presets.find((p) => p.id === id);
      const preset: ProviderPreset = {
        id,
        name: draft.name === "" ? draft.model : draft.name,
        base: draft.base,
        model: draft.model,
        cheap: text(r.cheap, 200),
        priceIn: price(r.priceIn, previous?.priceIn ?? 0),
        priceOut: price(r.priceOut, previous?.priceOut ?? 0),
      };
      if (!kept.some((p) => p.id === id)) kept.push(preset);
      // A string writes the key, null clears it, anything else leaves it alone.
      setProviderKey(db, id, typeof r.apiKey === "string" ? r.apiKey : r.apiKey === null ? "" : null);
    }
    if (kept.length === 0) return reply.code(400).send({ error: "нужен хотя бы один пресет", code: "preset_args" });
    const wanted = new Set(kept.map((p) => p.id));
    const asked = typeof request.body?.active === "string" ? request.body.active : "";
    const active = wanted.has(asked)
      ? asked
      : wanted.has(before.active)
        ? before.active
        : (kept[0]?.id ?? "");
    saveProviders(db, { active, presets: kept });
    // A key dies with its preset: an orphan secret under a deleted id is a
    // secret nobody can look at or remove from the screen.
    for (const gone of before.presets) if (!wanted.has(gone.id)) setProviderKey(db, gone.id, "");
    return { active, presets: kept.map(presetView) };
  });

  // «Check» names the endpoint it probes — the one under the button, not the
  // active one, or the test would prove nothing about what the learner typed.
  app.post<{ Params: { id: string } }>("/v1/providers/:id/test", async (request, reply) => {
    const preset = listProviders(db).presets.find((p) => p.id === request.params.id);
    if (preset === undefined) return reply.code(404).send({ error: "нет такого пресета", code: "preset_missing" });
    try {
      const answer = await buildTransport({
        base: preset.base,
        model: preset.model,
        cheap: "",
        apiKey: providerKey(db, preset.id),
        priceIn: 0,
        priceOut: 0,
      }).chat({ messages: [{ role: "user", content: "ping" }], tools: [] });
      return { ok: true, stop: answer.stop };
    } catch (error) {
      return reply.code(502).send({ ok: false, error: String(error instanceof Error ? error.message : error), code: "provider_unreachable" });
    }
  });

  // What the next teacher call would carry, measured from the very builders
  // that assemble it. A number on screen names its source; a zero line stays
  // visible, because «the map rides as 0 nodes» is a promise, while a missing
  // row is only silence.
  app.get<{ Params: { id: string } }>("/v1/sessions/:id/outbound", (request, reply) => {
    let lesson;
    try {
      lesson = ensureLesson(db, request.params.id);
    } catch {
      return reply.code(404).send({ error: "нет такого урока", code: "no_session" });
    }
    const messages = transcriptMessages(listEvents(db, request.params.id, { afterSeq: 0 }), {
      aim: lesson.aim,
      ready_when: lesson.ready_when,
      phase: lesson.phase,
    });
    const charsOf = (list: readonly string[]): number => list.reduce((sum, text) => sum + text.length, 0);
    const { nodes, edges } = readGraph(db);
    return outboundPlan({
      protocolEvents: messages.length,
      protocolChars: charsOf(messages.map((message) => message.content)),
      aim: lesson.aim ?? "",
      graphNodes: nodes.length,
      graphEdges: edges.length,
      graphChars: charsOf(nodes.map((node) => `${node.title}${node.summary}`)) + charsOf(edges.map((edge) => edge.kind)),
      quoteChars: charsOf(messages.filter((message) => message.content.startsWith("[материал:")).map((message) => message.content)),
      briefingChars: teacherBriefing(lesson.phase, lesson.kind).length + OUTPUT_BRIEFING.length,
    });
  });

  app.post<{ Params: { id: string }; Body: { model?: unknown; thinking?: unknown; preset?: unknown } }>(
    "/v1/sessions/:id/model",
    (request, reply) => {
      const model = typeof request.body?.model === "string" && request.body.model.trim() !== "" ? request.body.model.trim() : null;
      const thinking = typeof request.body?.thinking === "string" ? request.body.thinking : null;
      const preset = typeof request.body?.preset === "string" && request.body.preset.trim() !== "" ? request.body.preset.trim() : null;
      // a lesson may only name a preset that exists: a typo would silently run
      // the lesson on the active provider while the header claims another
      if (preset !== null && presetConfigById(preset) === null) {
        return reply.code(400).send({ error: "такого пресета нет", code: "preset_unknown" });
      }
      try {
        ensureLesson(db, request.params.id);
        const lesson = setModel(db, request.params.id, model, thinking, preset);
        return { model: lesson.model, thinking: lesson.thinking, preset: lesson.preset };
      } catch (error) {
        return reply.code(400).send({ error: String(error instanceof Error ? error.message : error), code: "plugin_install" });
      }
    },
  );

  // Themes: the learner's own presets plus what installed plugins contribute
  // (namespaced, recomputed on every read — a plugin file on disk is the truth).
  function contributedPresets() {
    return scanPlugins(pluginsDir).flatMap((plugin) => pluginContributions(plugin).presets);
  }
  app.get("/v1/settings/themes", () => {
    const raw = getSetting(db, "themes");
    let core: ReturnType<typeof contributedPresets> = [];
    if (raw !== null) {
      try {
        core = parseThemePresetList(JSON.parse(raw)) ?? [];
      } catch {
        core = [];
      }
    }
    return { presets: [...core, ...contributedPresets()] };
  });
  app.put<{ Body: unknown }>("/v1/settings/themes", (request, reply) => {
    const presets = parseThemePresetList((request.body as { presets?: unknown })?.presets);
    if (presets === null) return reply.code(400).send({ error: "пресеты не проходят проверку", code: "theme_rejected" });
    const contributed = new Set(contributedPresets().map((preset) => preset.name));
    setSetting(db, "themes", JSON.stringify(presets.filter((preset) => !contributed.has(preset.name))));
    return { presets };
  });

  // Interface strings a plugin adds. Only `plugin.<name>.*` keys exist by
  // construction (validated at read time), so a plugin can extend the
  // interface but never rewrite a core screen's wording.
  app.get("/v1/strings", () => {
    const merged: { ru: Record<string, string>; en: Record<string, string> } = { ru: {}, en: {} };
    for (const plugin of scanPlugins(pluginsDir)) {
      const { strings } = pluginContributions(plugin);
      Object.assign(merged.ru, strings.ru);
      Object.assign(merged.en, strings.en);
    }
    return merged;
  });

  app.get("/v1/settings/models", async (_request, reply) => {
    const provider = activeTransportConfig();
    if (provider === null) return reply.code(503).send({ error: "провайдер не настроен", code: "no_provider" });
    try {
      const response = await fetch(`${provider.base}/models`, {
        ...(provider.apiKey === "" ? {} : { headers: { authorization: `Bearer ${provider.apiKey}` } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return reply.code(502).send({ error: `эндпоинт ответил ${response.status}`, code: "endpoint_answered" });
      const body = (await response.json()) as { data?: { id?: unknown }[] };
      const models = (body.data ?? []).map((m) => (typeof m.id === "string" ? m.id : "")).filter((m) => m !== "");
      return { models };
    } catch (error) {
      return reply.code(502).send({ error: String(error instanceof Error ? error.message : error), code: "provider_unreachable" });
    }
  });

  // The window is the band's filter: «сегодня» is the open debt, «неделя» shows the
  // coming seven days, «всё» shows the whole box. meta carries the band's numbers
  // with the page, so the strip and the list can never quote different counts.
  app.get<{ Querystring: { deck?: string; window?: string } }>("/v1/reviews/queue", (request) => {
    const deck = request.query.deck === undefined ? undefined : request.query.deck;
    const window: ReviewWindow = request.query.window === "week" || request.query.window === "all" ? request.query.window : "today";
    return {
      cards: dueCards(db, options.now, 20, deck, window),
      meta: reviewQueueMeta(db, options.now, deck),
    };
  });
  // Dictionary import: one card per «cue<sep>answer» line. Nodes are born
  // with the card (title = cue), so the graph learns what the deck teaches.
  app.post<{ Params: { id: string }; Body: { text?: unknown } }>(
    "/v1/decks/:id/cards/import",
    (request, reply) => {
      if (getDeck(db, request.params.id) === undefined) return reply.code(404).send({ error: "нет такой колоды" });
      const text = typeof request.body?.text === "string" ? request.body.text : "";
      if (text.trim() === "") return reply.code(400).send({ error: "в файле нет строк" });
      if (text.length > 200_000) return reply.code(413).send({ error: "файл больше 200 000 знаков", code: "file_too_large" });
      const { pairs, skipped } = parseCardPairs(text);
      for (const pair of pairs) {
        const node = upsertNode(db, { title: pair.cue.slice(0, 200), summary: pair.answer.slice(0, 600) });
        createCard(db, { nodeId: node.id, cue: pair.cue, points: [pair.answer], deckId: request.params.id });
      }
      return { created: pairs.length, skipped };
    },
  );
  app.get("/v1/decks", () => ({ decks: listDecks(db, options.now) }));
  app.post<{ Body: { title?: unknown } }>("/v1/decks", (request, reply) => {
    const title = typeof request.body?.["title"] === "string" ? request.body["title"] : "";
    if (title.trim() === "") return reply.code(400).send({ error: "нужно название колоды", code: "deck_title" });
    const deck = createDeck(db, capField(title, 200));
    // создан ресурс — 201, как у уроков: один контракт на весь API (m-10)
    reply.code(201);
    return { deck };
  });

  // A deck is a box, not knowledge: its cards survive into the default box.
  // The default box itself is undeletable — there is nowhere to put its cards.
  app.delete<{ Params: { id: string } }>("/v1/decks/:id", (request, reply) => {
    if (request.params.id === DEFAULT_DECK_ID) {
      return reply.code(400).send({ error: "основную колоду не удаляют", code: "deck_default" });
    }
    return deleteDeck(db, request.params.id)
      ? { ok: true }
      : reply.code(404).send({ error: "колоды нет", code: "deck_missing" });
  });

  app.post<{ Body: { card_id?: unknown; answer?: unknown; confidence?: unknown } }>(
    "/v1/reviews/answer",
    async (request, reply) => {
      const transport = resolveTransport();
      if (transport === undefined) return reply.code(503).send({ error: "модель не настроена", code: "no_model" });
      const cardId = typeof request.body?.card_id === "string" ? request.body.card_id : "";
      const answer = typeof request.body?.answer === "string" ? request.body.answer : "";
      // уверенность — процент; за его пределами значения нет, а не урезанное
      const confidence =
        Number.isInteger(request.body?.confidence) &&
        (request.body?.confidence as number) >= 1 &&
        (request.body?.confidence as number) <= 100
          ? (request.body?.confidence as number)
          : undefined;
      if (cardId === "") return reply.code(400).send({ error: "нужен card_id" });
      const outcome = await answerReview(db, cardId, answer, resolveTransport("cheap")!, {
        ...(confidence === undefined ? {} : { confidence }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      return outcome.ok ? outcome : reply.code(outcome.status).send({ error: outcome.error });
    },
  );

  app.get("/v1/reviews/count", () => ({ due: dueCardCount(db, options.now) }));
  app.get("/v1/reviews/stats", () => reviewStats(db, options.now));

  // Dictation: audio in, text out, through an OpenAI-compatible
  // /audio/transcriptions endpoint — which is exactly what a local whisper.cpp
  // serves. The key rides only on this request; the screen never reads it back.
  // Добыча графа из удержанных уроков: выключатель честности карты
  // («off = карта растёт только руками учителя»).
  app.get("/v1/settings/graph-extract", () => ({
    enabled: (getSetting(db, "graph_extract") ?? "") !== "off",
  }));
  app.put<{ Body: { enabled?: unknown } }>("/v1/settings/graph-extract", (request) => {
    setSetting(db, "graph_extract", request.body?.enabled === false ? "off" : "on");
    return { ok: true };
  });

  app.get("/v1/settings/dictation", () => {
    const raw = getSetting(db, "dictation");
    if (raw === null || raw === "") return { dictation: null };
    try {
      const d = JSON.parse(raw) as { base?: string; model?: string; apiKey?: string };
      return { dictation: { base: d.base ?? "", model: d.model ?? "", hasKey: (d.apiKey ?? "") !== "" } };
    } catch {
      return { dictation: null };
    }
  });
  app.post<{ Body: Record<string, unknown> }>("/v1/settings/dictation", (request, reply) => {
    const base = typeof request.body?.base === "string" ? request.body.base.trim() : "";
    const model = typeof request.body?.model === "string" ? request.body.model.trim() : "";
    const apiKey = typeof request.body?.apiKey === "string" ? request.body.apiKey.trim() : "";
    if (base === "" && model === "" && apiKey === "") {
      setSetting(db, "dictation", "");
      return { dictation: null };
    }
    if (base === "" || !/^https?:\/\//.test(base)) return reply.code(400).send({ error: "нужен http(s) адрес распознавателя", code: "dictation_args" });
    const previous = getSetting(db, "dictation");
    let oldKey = "";
    try {
      oldKey = previous && previous !== "" ? String((JSON.parse(previous) as { apiKey?: string }).apiKey ?? "") : "";
    } catch {
      oldKey = "";
    }
    setSetting(db, "dictation", JSON.stringify({ base, model: model === "" ? "whisper-1" : model, apiKey: apiKey === "" ? oldKey : apiKey }));
    return { dictation: { base, model: model === "" ? "whisper-1" : model, hasKey: (apiKey === "" ? oldKey : apiKey) !== "" } };
  });
  app.post("/v1/dictate", async (request, reply) => {
    const raw = getSetting(db, "dictation");
    let d: { base?: string; model?: string; apiKey?: string } = {};
    try {
      d = raw && raw !== "" ? (JSON.parse(raw) as typeof d) : {};
    } catch {
      d = {};
    }
    if (!d.base) return reply.code(503).send({ error: "распознаватель не настроен", code: "dictation_off" });
    const audio: unknown = request.body;
    if (!(audio instanceof Uint8Array) || audio.byteLength === 0) {
      return reply.code(400).send({ error: "нужны байты аудио", code: "dictation_args" });
    }
    if (audio.byteLength > 5_000_000) {
      return reply.code(413).send({ error: "аудио больше 5 МБ", code: "dictation_too_large" });
    }
    const mime = String(request.headers["content-type"] ?? "audio/webm");
    const ext = mime.includes("mp4") ? "mp4" : mime.includes("ogg") ? "ogg" : mime.includes("wav") ? "wav" : "webm";
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), `voice.${ext}`);
    form.append("model", d.model ?? "whisper-1");
    try {
      const response = await fetch(`${d.base.replace(/\/+$/, "")}/audio/transcriptions`, {
        method: "POST",
        body: form,
        ...(d.apiKey ? { headers: { authorization: `Bearer ${d.apiKey}` } } : {}),
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) return reply.code(502).send({ error: `распознаватель ответил ${response.status}`, code: "dictation_answered" });
      const body = (await response.json()) as { text?: unknown };
      if (typeof body.text !== "string") return reply.code(502).send({ error: "распознаватель не вернул текста", code: "dictation_answered" });
      return { text: body.text.slice(0, 4_000) };
    } catch (error) {
      return reply.code(502).send({ error: String(error instanceof Error ? error.message : error), code: "dictation_unreachable" });
    }
  });

  // Updates: only when the person presses the button, and the feed is theirs
  // to choose. The app never phones a vendor on its own; a check is a fetch
  // to one URL the person typed, with one number compared.
  app.post<{ Body: Record<string, unknown> }>("/v1/updates/check", async (request, reply) => {
    const url = typeof request.body?.url === "string" ? request.body.url.trim() : "";
    if (url === "" || !/^https?:\/\//.test(url)) {
      return reply.code(400).send({ error: "нужен http(s) адрес списка обновлений", code: "updates_args" });
    }
    let body: unknown;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return reply.code(502).send({ error: `отказал ${response.status}`, code: "updates_answered" });
      body = await response.json();
    } catch {
      return reply.code(502).send({ error: "список обновлений не отвечает", code: "updates_unreachable" });
    }
    const version = typeof (body as { version?: unknown })?.version === "string" ? String((body as { version: string }).version) : "";
    if (!/^[\w.+-]{1,40}$/.test(version)) return reply.code(502).send({ error: "в ответе нет понятной версии", code: "updates_answered" });
    const parts = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
    const [a, b] = [parts(APP_VERSION), parts(version)];
    let cmp = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      cmp = (a[i] ?? 0) !== (b[i] ?? 0) ? ((a[i] ?? 0) < (b[i] ?? 0) ? -1 : 1) : 0;
      if (cmp !== 0) break;
    }
    return { current: APP_VERSION, available: version, updateAvailable: cmp < 0 };
  });

  // Prompt overrides: one text per model role. The screen shows both the
  // default and what is in use, so an override never hides behind silence.
  app.get("/v1/settings/prompts", () => ({
    prompts: PROMPT_ROLES.map((role) => ({
      role,
      text: promptFor(db, role),
      isOverride: (getSetting(db, `prompt.${role}`) ?? "") !== "",
      default: DEFAULT_PROMPTS[role],
      max: PROMPT_MAX,
    })),
  }));
  app.put<{ Params: { role: string }; Body: Record<string, unknown> }>("/v1/settings/prompts/:role", async (request, reply) => {
    const role = request.params.role as PromptRole;
    if (!PROMPT_ROLES.includes(role)) return await reply.code(400).send({ error: "нет такой роли промпта", code: "prompt_args" });
    const text = request.body?.text;
    if (typeof text !== "string") return await reply.code(400).send({ error: "ожидался текст", code: "prompt_args" });
    const value = setPromptOverride(db, role, text);
    return await reply.send({ role, text: value, isOverride: value !== DEFAULT_PROMPTS[role] });
  });

  function sessionExists(id: string): boolean {
    return db.prepare("select 1 from session where id = ?").get(id) !== undefined;
  }

  // Practice focus: nodes the learner pins to a practice session. The teacher
  // sees the list every turn; the list itself is not a schedule (D-012 stands).
  app.get<{ Params: { id: string } }>("/v1/sessions/:id/practice/nodes", (request, reply) => {
    if (!sessionExists(request.params.id)) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
    return { nodes: listPracticeNodes(db, request.params.id) };
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/v1/sessions/:id/practice/nodes",
    (request, reply) => {
      if (!sessionExists(request.params.id)) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
      const nodeId = typeof request.body?.nodeId === "string" ? request.body.nodeId : "";
      try {
        addPracticeNode(db, request.params.id, nodeId);
      } catch {
        return reply.code(422).send({ error: "узла нет в графе", code: "no_node" });
      }
      return { nodes: listPracticeNodes(db, request.params.id) };
    },
  );
  app.delete<{ Params: { id: string; nodeId: string } }>(
    "/v1/sessions/:id/practice/nodes/:nodeId",
    (request, reply) => {
      if (!sessionExists(request.params.id)) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
      removePracticeNode(db, request.params.id, request.params.nodeId);
      return { nodes: listPracticeNodes(db, request.params.id) };
    },
  );

  // Extraction: a background job turns lesson material into cards with the
  // cheap model. It rides the same queue as teacher jobs — one worker, honest
  // statuses, and a crash leaves a named broken promise, not a silent gap.
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/v1/sessions/:id/extract", (request, reply) => {
    if (!sessionExists(request.params.id)) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
    const deck = typeof request.body?.deck === "string" ? request.body.deck.trim().slice(0, 64) : "";
    if (deck !== "" && getDeck(db, deck) === undefined) return reply.code(404).send({ error: "нет такой колоды", code: "no_deck" });
    const hasMaterial = listEvents(db, request.params.id, { limit: 2000 }).some((event) => event.type === "material");
    if (!hasMaterial) return reply.code(422).send({ error: "материала урока пока нет", code: "no_material" });
    const job = enqueueJob(db, { kind: "extract", sessionId: request.params.id, instruction: "извлечь карточки из материала", ...(deck === "" ? {} : { payload: deck }) });
    return reply.code(202).send({ job_id: job.id });
  });

  // FSRS wishes of the learner: retention, steps, day start. Invalid fields
  // fall back one by one at read time — a broken wish never reschedules the graph.
  app.get("/v1/settings/fsrs", () => ({ fsrs: getFsrsSettings(db) }));
  app.put<{ Body: Record<string, unknown> }>("/v1/settings/fsrs", async (request, reply) => {
    const raw = request.body;
    if (typeof raw !== "object" || raw === null) return await reply.code(400).send({ error: "ожидался объект", code: "fsrs_args" });
    const keys = ["desiredRetention", "learningStepsMin", "relearningStepsMin", "dayStartHour"];
    if (!keys.some((key) => key in raw)) return await reply.code(400).send({ error: "нет ни одного знакого поля", code: "fsrs_args" });
    // Store the sanitized wish, answer with what was stored: the screen shows
    // the schedule's real settings, not the learner's typo.
    const parsed = parseFsrsSettings(raw);
    setSetting(db, "fsrs", JSON.stringify(parsed));
    return await reply.send({ fsrs: parsed });
  });

  app.get<{ Querystring: { q?: string } }>("/v1/search", (request) => {
    const q = typeof request.query.q === "string" ? request.query.q.trim() : "";
    if (q === "") return { error: "empty_query" as const };
    return { results: searchNodes(db, q) };
  });

  app.get<{ Querystring: { limit?: string } }>("/v1/graph", (request) => {
    const limit = Number(request.query.limit) || undefined;
    return readGraph(db, limit);
  });

  // Where a person put a group of nodes. Positions are the learner's, not the
  // auto-layout's: once moved by hand, the graph keeps the human placement.

  // Live spread preview: the slider asks, the server answers with positions
  // it computed; the graph on screen changes, the database does not — until
  // apply:true carries the same preview down as the new world.
  app.post<{ Body: Record<string, unknown> }>("/v1/graph/relayout", async (request, reply) => {
    const spread = Number(request.body?.spread);
    if (!Number.isFinite(spread) || spread < 120 || spread > 2400) {
      return await reply.code(400).send({ error: "разнесение: 120…2400", code: "spread_bad" });
    }
    // physics dials ride along; clampParams inside relayout is the only judge
    const raw = (request.body?.params ?? {}) as Record<string, unknown>;
    const params: Record<string, number> = {};
    for (const key of ["repulsion", "attraction", "edgeLength", "centerPull", "clusterPull", "friction"] as const) {
      const value = Number(raw[key]);
      if (Number.isFinite(value)) params[key] = value;
    }
    const points = relayout(db, spread, params);
    if (request.body?.apply === true && points.length > 0) {
      savePositions(
        db,
        points.map((p) => ({ id: p.id, x: p.x, y: p.y })),
      );
    }
    return { positions: points, applied: request.body?.apply === true };
  });
  app.post<{ Body: Record<string, unknown> }>("/v1/graph/positions", (request, reply) => {
    const raw = request.body?.positions;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) {
      return reply.code(400).send({ error: "ожидается 1..500 позиций", code: "graph_pos" });
    }
    const clean: { id: string; x: number; y: number }[] = [];
    for (const item of raw) {
      const p = item as { id?: unknown; x?: unknown; y?: unknown };
      if (typeof p.id !== "string" || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        return reply.code(400).send({ error: "позиция: id, x, y", code: "graph_pos" });
      }
      clean.push({ id: p.id, x: Math.max(-1e6, Math.min(1e6, p.x)), y: Math.max(-1e6, Math.min(1e6, p.y)) });
    }
    savePositions(db, clean.filter((p) => getNode(db, p.id) !== undefined));
    return { ok: true, moved: clean.length };
  });

  async function extractCardsFromMaterial(db: Db, sessionId: string, deckId: string, cheap: Transport) {
    const events = listEvents(db, sessionId, { limit: 2000 });
    const material = [...events].reverse().find((event) => event.type === "material");
    const text = String((material?.payload as { text?: string } | undefined)?.text ?? "").slice(0, 20_000);
    if (text === "") throw new Error("материал пуст");
    const reply = await cheap.chat({
      messages: [
        {
          role: "system",
          content: 'Составь карточки Active Recall по материалу. Ответь строго JSON-массивом пар: [["вопрос","ответ"],...]. Без пояснений, до 40 пар.',
        },
        { role: "user", content: text },
      ],
      tools: [],
    });
    const { pairs, skipped } = parseExtractedPairs(reply.text);
    let created = 0;
    for (const pair of pairs) {
      const node = upsertNode(db, { title: pair.cue.slice(0, 200), summary: pair.answer.slice(0, 600) });
      createCard(db, { nodeId: node.id, cue: pair.cue, points: [pair.answer], ...(deckId === "" ? {} : { deckId }) });
      created += 1;
    }
    if (created === 0 && skipped === 0) throw new Error("модель не вернула ни одной пары");
    return { created, skipped };
  }

  // Добыча графа из урока (референс: extraction как фоновая работа дешёвой
  // модели, а не долг учителя). Берём события после последнего watermark'а,
  // просим JSON {nodes,chains}, склеиваем через upsertNode/addChain — дубли
  // гасит регистронезависимая сверка titles и уникальный индекс цепочек.
  async function extractGraphFromLesson(db: Db, sessionId: string, cheap: Transport) {
    const watermark = (db
      .prepare("select coalesce(max(json_extract(payload,'$.watermark')), 0) m from event where session_id = ? and type = 'extract'")
      .get(sessionId) as { m: number }).m;
    const events = listEvents(db, sessionId, { limit: 2000 }).filter((e) => e.seq > watermark);
    const txt = (v: unknown): string => (typeof v === "string" ? v : "");
    const lines: string[] = [];
    for (const event of events) {
      const p = event.payload as Record<string, unknown>;
      const text =
        event.type === "say" ? txt(p.text) :
        event.type === "check" ? `проверка: ${txt(p.prompt)}` :
        event.type === "verdict" ? `вердикт: ${txt(p.verdict)}` :
        event.type === "aim" ? `цель: ${txt(p.aim)}` :
        event.type === "node_add" ? `узёл: ${txt(p.title)}` :
        event.type === "chain" ? `цепочка: ${Array.isArray(p.premises) ? p.premises.map(txt).join(" ∧ ") : ""} ⟹ ${txt(p.conclusion)}` :
        event.type === "plan" ? "план пути" : "";
      if (text !== "") lines.push(`${event.actor}: ${text}`);
    }
    const transcript = lines.join("\n").slice(-14_000);
    if (transcript === "") return { nodes: 0, chains: 0, watermark };
    const titles = (db.prepare("select title from node limit 300").all() as { title: string }[]).map((r) => r.title);
    const reply = await cheap.chat({
      messages: [
        {
          role: "system",
          content:
            'Ты добытчик карты знаний. Из стенограммы урока возьми только то, что на уроке реально утверждалось. ' +
            'Ответь строго JSON без пояснений: {"nodes":[{"title":"2-7 слов","claim":"одно истинное утверждение"}],' +
            '"chains":[{"premises":["title"],"conclusion":"title","note":"почему посылки влекут заключение"}]}. ' +
            'Если понятие уже есть в списке существующих узлов — копируй название дословно (иначе создашь дубль). ' +
            'Цепочку давай только если вывод прозвучал в уроке. Пустые массивы, если нового ничего нет. До 20 узлов, до 10 цепочек.\n\nСуществующие узлы: ' +
            titles.join("; "),
        },
        { role: "user", content: transcript },
      ],
      tools: [],
    });
    const cleaned = reply.text.replace(/^\s*```[a-z]*\s*/i, "").replace(/\s*```\s*$/, "");
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("добыча: модель не вернула JSON");
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
      nodes?: { title?: unknown; claim?: unknown }[];
      chains?: { premises?: unknown; conclusion?: unknown; note?: unknown }[];
    };
    let nodes = 0;
    for (const raw of (parsed.nodes ?? []).slice(0, 20)) {
      const title = capField(txt(raw.title), MODEL_FIELD_LIMITS.stem);
      if (title === "" || getNodeByTitle(db, title) !== undefined) continue;
      upsertNode(db, { title, summary: capField(txt(raw.claim), MODEL_FIELD_LIMITS.reference), sessionId });
      nodes += 1;
    }
    let chains = 0;
    for (const raw of (parsed.chains ?? []).slice(0, 10)) {
      const conclusionTitle = txt(raw.conclusion);
      const premiseTitles = Array.isArray(raw.premises) ? raw.premises.map(txt).slice(0, 4) : [];
      const conclusion = getNodeByTitle(db, conclusionTitle);
      const premiseIds = premiseTitles.map((t) => getNodeByTitle(db, t)?.id ?? "");
      if (conclusion === undefined || premiseIds.length === 0 || premiseIds.some((id) => id === "")) continue;
      if (addChain(db, { conclusionId: conclusion.id, premiseIds, note: txt(raw.note).slice(0, 300), session: sessionId }) !== undefined) chains += 1;
    }
    return { nodes, chains, watermark: tailSeq(db, sessionId) };
  }

  // One turn per lesson at a time (M-09): the server is the single writer, so
  // an in-process set is the whole lock.
  const inFlight = new Set<string>();

  app.post<{ Params: { id: string } }>("/v1/sessions/:id/turn", async (request, reply) => {
    const sessionId = request.params.id;
    const known = db.prepare("select id from session where id = ?").get(sessionId);
    if (!known) return await reply.code(404).send({ error: "сессии нет", code: "no_session" });
    ensureLesson(db, sessionId);
    const lesson = getLesson(db, sessionId);
    const transport = resolveTransport("teacher", lesson.model ?? undefined, lesson.preset ?? undefined);
    if (transport === undefined) {
      return await reply.code(503).send({ error: "модель не настроена", code: "no_model" });
    }
    if (inFlight.has(sessionId)) {
      return await reply.code(409).send({ error: "ход уже идёт", code: "turn_running" });
    }
    inFlight.add(sessionId);
    // Stop means stop: the window closing or the button pressed cuts the
    // model call, not just the browser's patience.
    const turn = new AbortController();
    // «close» на request в Node 22 приходит, когда прочитано тело запроса,
    // а не когда умерло соединение: подписка на request резала каждый ход
    // на старте (aborted за 4 мс, 0 токенов). Соединение живёт в reply.raw.
    request.raw.once("aborted", () => turn.abort(new Error("ход остановлен на клиенте")));
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) turn.abort(new Error("ход остановлен на клиенте"));
    });
    try {
      const result = await runTurn(db, transport, sessionId, transcriptRequest(sessionId), turn.signal);
      const pricing = turnPricing(lesson.preset);
      return await reply.send({
        ...result,
        cost:
          pricing === null
            ? null
            : costFor(result.usage, pricing.priceIn, pricing.priceOut),
      });
    } catch (error) {
      // A stop is a stop, not a failure: the learner's stop belongs to the
      // transcript as turn_stopped, even when the model call died mid-flight.
      if (turn.signal.aborted) {
        appendEvent(db, { sessionId, type: "turn_stopped", actor: "server", payload: { round: 0 } });
        return await reply.code(409).send({ error: "ход остановлен", code: "turn_stopped" });
      }
      // A turn that never reached the model is a fact of the lesson too: the
      // transcript says so out loud instead of leaving a silent dead button.
      // node fetch says «fetch failed» and hides the reason in .cause — without
      // it the transcript row tells nobody that the endpoint was dead.
      const why =
        error instanceof Error
          ? [error.message, error.cause instanceof Error ? error.cause.message : typeof error.cause === "string" ? error.cause : ""]
              .filter((s) => s !== "")
              .join(": ")
          : String(error);
      appendEvent(db, { sessionId, type: "turn_failed", actor: "server", payload: { why } });
      return await reply.code(502).send({ error: "ход не записан", code: "turn_failed" });
    } finally {
      inFlight.delete(sessionId);
    }
  });

  app.post<{ Params: { id: string } }>("/v1/sessions/:id/answer", async (request, reply) => {
    const sessionId = request.params.id;
    const body = request.body as { check_id?: unknown; answer?: unknown; reasoning?: unknown; confidence?: unknown } | null;
    const checkId = typeof body?.check_id === "string" ? body.check_id : "";
    const raw = body?.answer;
    /* Ответ на выбор — это позиция, список позиций («отметь все верные»,
       пустой список — «верных нет») или честное pass/unknown. Список с
       дробью или строкой внутри — не отметка: такой клиент сломан, и молча
       бросить его отметку на сверку с ключем нельзя. */
    const marks =
      Array.isArray(raw) &&
      raw.length <= 8 &&
      raw.every((value) => Number.isInteger(value))
        ? (raw as number[])
        : undefined;
    const answer =
      raw === "pass" || raw === "unknown" ? raw
        : marks !== undefined ? marks
        : Number.isInteger(raw) ? (raw as number)
        : typeof raw === "string" && raw.trim() !== "" ? raw
        : null;
    if (checkId === "" || answer === null) {
      return await reply.code(400).send({ error: "нужны check_id и answer (число, список чисел, текст, pass или unknown)", code: "answer_args" });
    }
    const reasoning = typeof body?.reasoning === "string" && body.reasoning.trim() !== "" ? capField(body.reasoning.trim(), 2000) : undefined;
    // уверенность — процент; за его пределами значения нет, а не урезанное
    const confidence =
      Number.isInteger(body?.confidence) && (body?.confidence as number) >= 1 && (body?.confidence as number) <= 100
        ? (body?.confidence as number)
        : undefined;
    const verdict = await answerCheck(db, sessionId, checkId, answer, resolveTransport("cheap"), {
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(confidence === undefined ? {} : { confidence }),
    });
    if (!verdict.ok) return await reply.code(verdict.status).send({ error: verdict.error });
    return await reply.send({ verdict: verdict.verdict });
  });

  // The transcript is rebuilt from events each turn — the model sees exactly
  // what the lesson remembers, nothing more. A lesson opened without a word
  // from the learner sends one on their behalf: that is what "start" means.
  /** Uncovered fragments ride in the system line, ids included: a model that
   * cannot see the ids would have to invent them, and every mark_covered would
   * be refused for a reason it has no way to fix (M-16, M-17). */
  function coverageBriefing(sessionId: string): string {
    const rows = coverage(db, sessionId).filter((item) => item.fragments > 0);
    if (rows.length === 0) return "";
    return rows
      .map((item) => {
        const open = item.uncovered.slice(0, 12).map((row) => row.id).join(", ");
        return `Покрытие материала «${item.name}»: ${item.covered} из ${item.fragments}.` +
          (open === "" ? " Непокрытых не осталось." : ` Непокрытые id: ${open}${item.uncovered.length > 12 ? ", …" : ""}.`);
      })
      .join(" ") + " Закрывай фрагменты инструментом mark_covered, когда узел их разбирает.";
  }

  function transcriptRequest(sessionId: string): (id: string) => ChatRequest {
    return () => {
      // The transcript is rebuilt from events each turn — the model sees
      // exactly what the lesson remembers. Past the limit old events ride as
      // a digest (M-10), never silently dropped.
      const events = listEvents(db, sessionId, { limit: 2000 });
      const messages: Message[] = [
        {
          role: "system",
          content: `${promptFor(db, "teacher")} ${(() => { const lesson = getLesson(db, sessionId); return teacherBriefing(lesson.phase, lesson.kind); })()} ${(() => {
            const nodes = listPracticeNodes(db, sessionId);
            return nodes.length === 0 ? "" : `Узлы практики: ${nodes.map((n) => n.title).join("; ")}.`;
          })()} ${coverageBriefing(sessionId)} ${OUTPUT_BRIEFING}`,
        },
        ...transcriptMessages(events, getLesson(db, sessionId)),
      ];
      if (!messages.some((message) => message.role === "user")) {
        const session = db.prepare("select title from session where id = ?").get(sessionId) as
          | { title: string }
          | undefined;
        messages.push({ role: "user", content: `Начни урок по теме: ${session?.title ?? "?"}` });
      }
      const thinking = getLesson(db, sessionId).thinking;
      return { messages, ...(thinking === null ? {} : { thinking }) };
    };
  }

  // Background jobs: an instruction rides the transcript as a server note,
  // the turn runs under the same one-turn lock, and delivery is the lesson
  // feed itself — a background turn writes what a foreground turn writes.
  abandonRunningJobs(db, options.now);
  let draining = false;
  async function drainJobs(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      for (;;) {
        const job = claimQueuedJob(db, options.now);
        if (job === null) return;
        if (inFlight.has(job.session_id)) {
          // The lesson is speaking: the job waits, the queue does not burn.
          db.prepare("update job set status = 'queued', started_at = null where id = ?").run(job.id);
          return;
        }
        const transport = resolveTransport("teacher");
        if (transport === undefined) {
          finishJob(db, job.id, "failed", "модель не настроена", options.now);
          continue;
        }
        appendEvent(db, {
          sessionId: job.session_id,
          type: "job",
          actor: "server",
          payload: { job_id: job.id, kind: job.kind, instruction: job.instruction },
        });
        try {
          inFlight.add(job.session_id);
          try {
            if (job.kind === "research" || job.kind === "background") {
              // A job turn is a turn of the lesson under a closed set of rights:
              // whatever it writes lands in the same feed a human writes into.
              const instruction = job.instruction;
              await runTurn(db, transport, job.session_id, (id) => {
                const base = transcriptRequest(id)(id);
                return {
                  ...base,
                  messages: [
                    { role: "system", content: backgroundBriefing(job.kind, instruction) },
                    ...base.messages.slice(1),
                  ],
                };
              }, undefined, "background");
              finishJob(db, job.id, "done", "ход записан в урок", options.now);
            } else if (job.kind === "demo") {
              // Строитель демо: пишет HTML, headless проверяет, чинит до
              // чистого результата; в урок попадает только проверенное.
              const built = await buildDemo(transport, parseDemoPayload(job.payload));
              appendEvent(db, {
                sessionId: job.session_id,
                type: "demo",
                actor: "teacher",
                payload: { title: built.title, html: built.html },
              });
              finishJob(db, job.id, "done", "демо проверено и показано", options.now);
            } else if (job.kind === "extract") {
              const done = await extractCardsFromMaterial(db, job.session_id, job.payload, resolveTransport("cheap") ?? transport);
              appendEvent(db, {
                sessionId: job.session_id,
                type: "cards_added",
                actor: "server",
                payload: { created: done.created, skipped: done.skipped },
              });
              finishJob(db, job.id, "done", `карточек: ${done.created}${done.skipped > 0 ? `, пропущено: ${done.skipped}` : ""}`, options.now);
            } else if (job.kind === "graph_extract") {
              const done = await extractGraphFromLesson(db, job.session_id, resolveTransport("cheap") ?? transport);
              appendEvent(db, {
                sessionId: job.session_id,
                type: "extract",
                actor: "server",
                payload: { nodes: done.nodes, chains: done.chains, watermark: done.watermark },
              });
              finishJob(db, job.id, "done", `узлов: ${done.nodes}, цепочек: ${done.chains}`, options.now);
            } else {
              await runTurn(db, transport, job.session_id, transcriptRequest(job.session_id), undefined, "background");
              finishJob(db, job.id, "done", "ход записан в урок", options.now);
            }
          } finally {
            inFlight.delete(job.session_id);
          }
        } catch (error) {
          finishJob(db, job.id, "failed", String(error instanceof Error ? error.message : error), options.now);
        }
      }
    } finally {
      draining = false;
    }
  }
  const jobTimer = setInterval(() => {
    void drainJobs();
  }, 1500);
  jobTimer.unref();

  app.post<{ Params: { id: string }; Body: { instruction?: unknown } }>(
    "/v1/sessions/:id/background",
    (request, reply) => {
      const known = db.prepare("select id from session where id = ?").get(request.params.id);
      if (!known) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
      const instruction = typeof request.body?.instruction === "string" ? request.body.instruction.trim() : "";
      if (instruction === "" || instruction.length > 2000)
        return reply.code(400).send({ error: "указание нужно, до 2000 знаков", code: "instruction_needed" });
      const job = enqueueJob(db, { kind: "background", sessionId: request.params.id, instruction }, options.now);
      void drainJobs();
      return reply.code(202).send({ job: { id: job.id, status: job.status } });
    },
  );
  // Research is a background job with its own instruction default: the person
  // asks «do the digging», not «write the exact prompt».
  app.post<{ Params: { id: string }; Body: { instruction?: unknown } }>(
    "/v1/sessions/:id/research",
    (request, reply) => {
      const known = db.prepare("select id from session where id = ?").get(request.params.id);
      if (!known) return reply.code(404).send({ error: "сессии нет", code: "no_session" });
      const raw = typeof request.body?.instruction === "string" ? request.body.instruction.trim() : "";
      if (raw.length > 2000) return reply.code(400).send({ error: "указание слишком длинное", code: "instruction_needed" });
      const job = enqueueJob(
        db,
        { kind: "research", sessionId: request.params.id, instruction: raw === "" ? "исследовать тему урока" : raw },
        options.now,
      );
      void drainJobs();
      return reply.code(202).send({ job: { id: job.id, status: job.status } });
    },
  );
  app.get("/v1/jobs", () => ({
    jobs: listJobs(db).map((j) => ({
      id: j.id,
      kind: j.kind,
      session_id: j.session_id,
      instruction: j.instruction.slice(0, 120),
      status: j.status,
      detail: j.detail,
      created_at: j.created_at,
      finished_at: j.finished_at,
      session_title: j.session_title,
    })),
  }));

  return {
    app,
    db,
    token,
    listen: async () => {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const url = new URL(address);
      return { port: Number(url.port) };
    },
    close: async () => {
      clearInterval(jobTimer);
      await app.close();
      db.close();
    },
  };
}

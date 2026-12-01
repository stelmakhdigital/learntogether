import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  createSession,
  endpointOf,
  failureText,
  listSessions,
  modelInfo,
  readConfig,
  type ModelLine,
  type Session,
} from "./api.ts";
import { readLanguage, saveLanguage, translate, type Key, type Language } from "./i18n.ts";
import { LessonScreen, type Translate } from "./Lesson.tsx";
import { MapScreen } from "./Map.tsx";
import { when } from "./time.ts";
import { begin, failed, kindOf, loaded, type Load } from "./state.ts";

function technical(error: unknown, t: Translate, fallback: string): string {
  return failureText(error, t) ?? (error instanceof Error ? error.message : fallback);
}

function rowsOf<T>(state: Load<T>): T[] | null {
  if (state.status === "ready") return state.items;
  if (state.status === "idle") return null;
  return state.stale;
}

export function App() {
  const [language, setLanguage] = useState<Language>(() => readLanguage(globalThis.localStorage));
  const [sessions, setSessions] = useState<Load<Session>>({ status: "idle" });
  const [model, setModel] = useState<Load<ModelLine>>({ status: "idle" });
  const [draft, setDraft] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<Session | null>(null);
  const [mapShown, setMapShown] = useState(false);

  const config = useMemo(readConfig, []);
  const t = useCallback(
    (key: Key, params?: Record<string, string | number>) => translate(language, key, params),
    [language],
  );

  useEffect(() => {
    document.documentElement.lang = language;
    saveLanguage(globalThis.localStorage, language);
  }, [language]);

  useEffect(() => {
    if (config.token === null) {
      setSessions(failed(t("server.notoken")));
      setModel(failed(t("server.notoken")));
      return;
    }
    let alive = true;
    setSessions((previous) => begin(previous));
    setModel((previous) => begin(previous));
    listSessions(config)
      .then((data) => alive && setSessions(loaded(data.sessions)))
      .catch((error: unknown) => {
        if (alive) setSessions((previous) => failed(technical(error, t, t("server.offline", { endpoint: endpointOf(config) })), previous));
      });
    modelInfo(config)
      .then((line) => alive && setModel(loaded([line])))
      .catch((error: unknown) => {
        if (alive) setModel((previous) => failed(technical(error, t, t("model.unreachable")), previous));
      });
    return () => {
      alive = false;
    };
  }, [config, attempt, t]);

  async function addLesson(event: FormEvent): Promise<void> {
    event.preventDefault();
    const title = draft.trim();
    if (title === "") {
      setCreateError(t("lessons.new.placeholder"));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      await createSession(config, title);
      setDraft("");
      setAttempt((n) => n + 1);
    } catch (error: unknown) {
      setCreateError(technical(error, t, t("lessons.new.failed")));
    } finally {
      setCreating(false);
    }
  }

  const kind = kindOf(sessions);
  const rows = rowsOf(sessions);

  return (
    <div className="shell">
      <header className="top">
        <div>
          <h1>{t("app.name")}</h1>
          <p className="tagline">{t("app.tagline")}</p>
        </div>
        <div className="top-actions">
          <button type="button" className="ghost" onClick={() => setMapShown((on) => !on)} aria-pressed={mapShown}>
            {t("map.enter")}
          </button>
          <button type="button" className="ghost" onClick={() => setLanguage(language === "ru" ? "en" : "ru")}>
            {t("lang.switch")}
          </button>
        </div>
      </header>

      <main>
        {mapShown ? (
          <MapScreen config={config} t={t} language={language} currentSessionId={opened?.id ?? null} />
        ) : opened !== null ? (
          <LessonScreen session={opened} config={config} t={t} language={language} onBack={() => setOpened(null)} />
        ) : (
        <section aria-labelledby="lessons-heading" className="lessons">
          <div className="section-head">
            <h2 id="lessons-heading">{t("lessons.title")}</h2>
            {sessions.status === "ready" && (
            <span className="count">{t("lessons.count", { count: sessions.items.length })}</span>
          )}
          </div>

          <form className="new" onSubmit={(event) => void addLesson(event)}>
            <input
              type="text"
              value={draft}
              placeholder={t("lessons.new.placeholder")}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={t("lessons.new")}
            />
            <button type="submit" disabled={creating}>
              {t("lessons.new")}
            </button>
          </form>
          {createError !== null && <p role="alert">{createError}</p>}

          {kind === "loading" && <p role="status">{t("lessons.loading")}</p>}
          {kind === "empty" && <p className="empty">{t("lessons.empty")}</p>}
          {(kind === "error" || kind === "stale") && (
            <p role="alert" className={kind === "stale" ? "warning" : "error"}>
              {sessions.status === "error" ? sessions.message : t("lessons.error")}{" "}
              <button type="button" className="ghost" onClick={() => setAttempt((n) => n + 1)}>
                {t("lessons.retry")}
              </button>
            </p>
          )}

          {rows !== null && rows.length > 0 && (
            <ul className="list">
              {rows.map((session) => (
                <li key={session.id}>
                  <button type="button" className="row-title" onClick={() => setOpened(session)}>
                    {session.title}
                  </button>
                  <time dateTime={session.created_at}>{when(session.created_at, language)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
        )}
      </main>

      <footer className="bottom">
        <ModelStrip state={model} t={t} />
      </footer>
    </div>
  );
}

function ModelStrip({
  state,
  t,
}: {
  state: Load<ModelLine>;
  t: (key: Key, params?: Record<string, string | number>) => string;
}) {
  const kind = kindOf(state);
  if (kind === "loading" || kind === "idle") return <span role="status">{t("lessons.loading")}</span>;
  if (state.status === "error") {
    return <span role="alert" className="error">{state.message}</span>;
  }
  if (state.status !== "ready") {
    return (
      <span role="alert" className="error">
        {t("lessons.error")}
      </span>
    );
  }
  const line = state.items[0];
  if (line === undefined || !line.configured) return <span className="muted">{t("model.notconfig")}</span>;
  return (
    <span className="muted">
      {t("model.line", { model: line.model ?? "?", endpoint: line.endpoint ?? "?" })} ·{" "}
      {line.keyPresent ? t("model.key") : t("model.nokey")}
    </span>
  );
}

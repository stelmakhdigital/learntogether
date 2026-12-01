import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, readTokenFromUrl, type SessionRow } from "./api.ts";
import { LANG_OPTIONS, translate, type Lang } from "./i18n.ts";
import { Lesson } from "./Lesson.tsx";
import { Graph } from "./Graph.tsx";
import { Boundary } from "./Boundary.tsx";
import "./styles/tokens.css";
import "./styles/app.css";

type Screen = { kind: "loading" } | { kind: "error" } | { kind: "ready"; sessions: SessionRow[] };

function useLang(): [Lang, (lang: Lang) => void] {
  const [lang, setLang] = useState<Lang>((localStorage.getItem("lth.lang") as Lang) ?? "ru");
  const apply = (next: Lang): void => {
    localStorage.setItem("lth.lang", next);
    setLang(next);
  };
  return [lang, apply];
}

function useTheme(): [string, (theme: string) => void] {
  const [theme, setTheme] = useState<string>(localStorage.getItem("lth.theme") ?? "dark-ink");
  useEffect(() => {
    document.documentElement.dataset["theme"] = theme;
  }, [theme]);
  return [theme, (next: string) => (localStorage.setItem("lth.theme", next), setTheme(next))];
}

function App(): React.ReactElement {
  const [lang, setLang] = useLang();
  const [theme, setTheme] = useTheme();
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [opened, setOpened] = useState<string | null>(() =>
    location.hash.startsWith("#ses_") ? location.hash.slice(1) : null,
  );
  const [view, setView] = useState<"lessons" | "graph">(() => (location.hash === "#graph" ? "graph" : "lessons"));
  const [draft, setDraft] = useState("");
  const t = (key: string): string => translate(lang, key);

  useEffect(() => {
    let alive = true;
    setScreen({ kind: "loading" });
    api
      .sessions()
      .then((sessions) => alive && setScreen({ kind: "ready", sessions }))
      .catch(() => alive && setScreen({ kind: "error" }));
    return () => {
      alive = false;
    };
  }, [reload]);

  const create = async (): Promise<void> => {
    const title = draft.trim();
    if (title === "") return;
    setDraft("");
    const { id } = await api.createSession(title);
    setOpened(id);
  };

  if (opened !== null) {
    return (
      <Lesson
        sessionId={opened}
        lang={lang}
        onBack={() => {
          setOpened(null);
          location.hash = "";
          setReload((n) => n + 1);
        }}
      />
    );
  }

  return (
    <div className="shell">
      <header className="topbar">
        <h1 className="brand">{t("app.title")}</h1>
        <nav className="picker" aria-label={t("app.title")}>
          <button className={view === "lessons" ? "tab tab-on" : "tab"} onClick={() => setView("lessons")}>
            {t("nav.lessons")}
          </button>
          <button className={view === "graph" ? "tab tab-on" : "tab"} onClick={() => (setView("graph"), (location.hash = "graph"))}>
            {t("nav.graph")}
          </button>
        </nav>
        <div className="picker">
          <label>
            {t("lang.label")}{" "}
            <select value={lang} onChange={(event) => setLang(event.target.value as Lang)}>
              {LANG_OPTIONS.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("theme.label")}{" "}
            <select value={theme} onChange={(event) => setTheme(event.target.value)}>
              <option value="dark-ink">dark-ink</option>
              <option value="light-paper">light-paper</option>
              <option value="high-contrast">high-contrast</option>
              <option value="sepia">sepia</option>
            </select>
          </label>
        </div>
      </header>
      {view === "graph" ? (
        <Boundary fallback={<p className="state state-error" style={{ padding: "var(--space-6)" }}>{t("graph.error")}</p>}>
          <Graph lang={lang} theme={theme} />
        </Boundary>
      ) : (
      <main>
        <div className="new-session">
          <input
            value={draft}
            placeholder={t("sessions.placeholder")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void create()}
          />
          <button disabled={draft.trim() === ""} onClick={() => void create()}>
            {t("sessions.add")}
          </button>
        </div>
        {screen.kind === "loading" && <p className="state">{t("sessions.loading")}</p>}
        {screen.kind === "error" && (
          <p className="state state-error">
            {t("sessions.error")}{" "}
            <button onClick={() => setReload((n) => n + 1)}>{t("sessions.retry")}</button>
          </p>
        )}
        {screen.kind === "ready" && screen.sessions.length === 0 && <p className="state">{t("sessions.empty")}</p>}
        {screen.kind === "ready" && screen.sessions.length > 0 && (
          <ul className="sessions">
            {screen.sessions.map((session) => (
              <li key={session.id}>
                <button className="session-link" onClick={() => setOpened(session.id)}>
                  {session.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>
      )}
    </div>
  );
}

readTokenFromUrl();
// Any uncaught error must be readable from the outside (smoke reads stderr).
window.addEventListener("error", (event) =>
  console.error("window error", event.error instanceof Error ? event.error.stack : event.message),
);
const root = document.getElementById("root");
if (root === null) throw new Error("missing #root container");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

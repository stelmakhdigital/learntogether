import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, readTokenFromUrl, type SessionRow } from "./api.ts";
import { LANG_OPTIONS, translate, type Lang } from "./i18n.ts";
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

  return (
    <div className="shell">
      <header className="topbar">
        <h1 className="brand">{t("app.title")}</h1>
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
      <main>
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
              <li key={session.id}>{session.title}</li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

readTokenFromUrl();
const root = document.getElementById("root");
if (root === null) throw new Error("missing #root container");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

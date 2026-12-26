import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, readTokenFromUrl, type SessionRow } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { caption } from "./lib/plain.ts";
import { watchForNewBuild } from "./lib/deploy.ts";
import {
  LANG_OPTIONS,
  pluralForm,
  setPluginStrings,
  translate,
  type Lang,
} from "./i18n.ts";
import { failureKind, failureText } from "./lib/failure.ts";
import {
  filterSessions,
  formatWhen,
  loadFailed,
  REVIEWS_TITLE,
  startLoad,
  type Screen,
  type SideFilter,
} from "./lib/sessions.ts";
import { Chains } from "./Chains.tsx";
import { Plans } from "./Plans.tsx";
import { Palette } from "./Palette.tsx";
import { DictateButton, Lesson, ModelMenu } from "./Lesson.tsx";
import { Graph } from "./Graph.tsx";
import { Reviews } from "./Reviews.tsx";
import { Decks } from "./Decks.tsx";
import { OutboundSection, ProvidersSection } from "./Providers.tsx";
import type {
  FsrsSettings,
  ImportTable,
  JobView,
  PluginView,
  PromptView,
  ThemePreset,
} from "./api.ts";
import { presetCss } from "./lib/theme.ts";
import {
  appearanceCss,
  loadAppearance,
  OVERRIDE_TOKENS,
  saveAppearance,
  SCALE_RANGE,
  TEXT_RANGE,
  type Appearance,
} from "./lib/appearance.ts";
import { keyAction } from "./lib/keys.ts";
import { markBuild, runningBuild, watchUpdate } from "./lib/update.ts";
import {
  closeShell,
  reconcileHash,
  hashOf,
  openShell,
  setDrawer,
  setSheet,
  shellFromHash,
  stepSheet,
  type Shell,
  type Surface,
} from "./lib/shell.ts";
import { Sheet } from "./Sheet.tsx";
import { useFocusReturn } from "./lib/focus.ts";
import { Boundary } from "./Boundary.tsx";
import { StateScreen } from "./State.tsx";
import "katex/dist/katex.min.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./looks.css";
import "./modern.css";
import "./map.css";
import "./looks-v2.css";
import "./styles/template.css";

function useLang(): [Lang, (lang: Lang) => void] {
  const [lang, setLang] = useState<Lang>(
    (localStorage.getItem("lth.lang") as Lang) ?? "ru",
  );
  // the document speaks the language the screen switched to — screen readers
  // pick pronunciation from <html lang>, not from our state
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const apply = (next: Lang): void => {
    localStorage.setItem("lth.lang", next);
    setLang(next);
  };
  return [lang, apply];
}

/* Разбор интерфейса идёт по одному утверждённому шаблону
 * (mockups/ux-template), поэтому визуал зафиксирован: один лук и одна тема.
 * Правило живёт в lib/look.ts и действует и на адрес: ?look= / ?theme= из
 * закладки больше не уводят окно на другой слой CSS — именно так одно окно
 * сутки жило старой полосой ответа, пока второе показывало исправленную. */
import {
  LOCK_LOOK,
  LOCK_THEME,
  resolveLook,
  resolveTheme,
  VISUAL_LOCK,
} from "./lib/look.ts";
/* Наружу те же имена: окно человека и отладочные ссылки читают замок отсюда.
   Одного `export … from` мало — оно не вносит имя в локальную область, и
   собственный код main.tsx падал на VISUAL_LOCK при typecheck. */
export { VISUAL_LOCK, LOCK_LOOK, LOCK_THEME };

function useTheme(): [string, (theme: string) => void] {
  const [theme, setTheme] = useState<string>(() => {
    // ?theme= wins once, like ?look= — the variant links arrive in their own light
    const url = new URL(window.location.href);
    const choice = resolveTheme(
      url.searchParams.get("theme"),
      localStorage.getItem("lth.theme"),
    );
    if (choice.clearParam) {
      url.searchParams.delete("theme");
      window.history.replaceState(null, "", url);
    }
    localStorage.setItem("lth.theme", choice.look);
    return choice.look;
  });
  useEffect(() => {
    document.documentElement.dataset["theme"] = theme;
  }, [theme]);
  return [
    theme,
    (next: string) => (localStorage.setItem("lth.theme", next), setTheme(next)),
  ];
}

const LOOKS = ["v2", "modern", "ref", "hybrid", "tight", "base"] as const;

/** Interface variant: ?look= wins once, then the choice is local. A variant
 * is a lens over one component tree — html[data-look], never a fork. */

function useLook(): [string, (look: string) => void] {
  const [look, setLookState] = useState<string>(() => {
    const url = new URL(window.location.href);
    const choice = resolveLook(
      url.searchParams.get("look"),
      localStorage.getItem("lth.look"),
    );
    if (choice.clearParam) {
      url.searchParams.delete("look");
      window.history.replaceState(null, "", url);
    }
    localStorage.setItem("lth.look", choice.look);
    return choice.look;
  });
  useEffect(() => {
    if (look === "base") delete document.documentElement.dataset["look"];
    else document.documentElement.dataset["look"] = look;
  }, [look]);
  return [
    look,
    (next: string) => (
      localStorage.setItem("lth.look", next),
      setLookState(next)
    ),
  ];
}

/** The picker for variants — in Appearance, where looks live. Choosing is
 * instant and reversible; nothing is saved server-side. */
/** Язык интерфейса — та же пара кнопок, что и у вида: привычное движение рук. */
function LanguageSection(props: {
  t: (key: string) => string;
  lang: Lang;
  setLang: (lang: Lang) => void;
}): React.ReactElement {
  return (
    <div className="plugins-section">
      <h3>{props.t("lang.title")}</h3>
      <div className="filters" role="group" aria-label={props.t("lang.title")}>
        {LANG_OPTIONS.map((option) => (
          <button
            key={option.code}
            className={props.lang === option.code ? "tab tab-on" : "tab"}
            aria-pressed={props.lang === option.code}
            onClick={() => props.setLang(option.code)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function LookSection(props: {
  t: (key: string) => string;
  look: string;
  setLook: (look: string) => void;
}): React.ReactElement {
  return (
    <div className="plugins-section">
      <h3>{props.t("look.title")}</h3>
      <div className="filters" role="group" aria-label={props.t("look.title")}>
        {LOOKS.map((item) => (
          <button
            key={item}
            className={props.look === item ? "tab tab-on" : "tab"}
            aria-pressed={props.look === item}
            onClick={() => props.setLook(item)}
          >
            {props.t(`look.${item}`)}
          </button>
        ))}
      </div>
      <p className="state">{props.t("look.hint")}</p>
    </div>
  );
}

function describeError(error: unknown, t: (key: string) => string): string {
  // Raw English statuses are for logs; the person gets the state they are in.
  return failureText(error, t);
}

function App(): React.ReactElement {
  const [lang, setLang] = useLang();
  const [, setStringsLoaded] = useState(false);
  useEffect(() => {
    // Plugin strings arrive once; a plugin without them changes nothing.
    api
      .strings()
      .then((r) => {
        setPluginStrings(r);
        setStringsLoaded(true);
      })
      .catch(() => setStringsLoaded(true));
  }, []);
  const [theme, setTheme] = useTheme();
  const [look, setLook] = useLook();
  const [appearance, setAppearanceState] = useState<Appearance>(loadAppearance);
  useEffect(() => {
    // The look editor writes one style tag after the theme sheets: same
    // specificity plus later order is the whole override mechanism.
    let el = document.getElementById("lth-appearance");
    if (el === null) {
      el = document.createElement("style");
      el.id = "lth-appearance";
      document.head.append(el);
    }
    el.textContent = appearanceCss(appearance);
    saveAppearance(appearance);
  }, [appearance]);
  const setAppearance = (next: Appearance): void => setAppearanceState(next);
  const [presets, setPresets] = useState<ThemePreset[]>([]);
  useEffect(() => {
    api
      .themes()
      .then((r) => setPresets(r.presets))
      .catch(() => setPresets([]));
  }, []);
  useEffect(() => {
    // Custom themes ride a style tag scoped to their own data-theme value:
    // a preset never reaches inside the built-in ones.
    let el = document.getElementById("lth-custom-themes");
    if (el === null) {
      el = document.createElement("style");
      el.id = "lth-custom-themes";
      document.head.append(el);
    }
    el.textContent = presets.map(presetCss).join("\n");
  }, [presets]);
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  // The map is the home surface; every screen is a sheet over it (docs/shell.md).
  const [shell, setShell] = useState<Shell>(() => {
    let initial = shellFromHash(location.hash);
    // On a phone the drawer is a full-screen overlay: opening it on the way in
    // hides the very map the address just opened. It is one tap away instead.
    // ui-lint-disable no-magic-number — брейкпоинт в matchMedia: CSS-переменные в медиа-запросе не подставляются
    // На главной поверхности drawer запоминается (как в референсе): закрыл —
    // остался закрытым после перезагрузки, а не всплыл снова.
    if (
      initial.surface === "none" &&
      localStorage.getItem("lth.drawer") !== null
    ) {
      initial = {
        ...initial,
        drawer: localStorage.getItem("lth.drawer") === "1",
      };
    }
    // first visit: the rail is the composition's anchor (Learnharness/rail
    // references) — the map owns the rest of the screen, the rail stays
    // one tap away via the capsule menu once closed
    if (
      initial.surface === "none" &&
      localStorage.getItem("lth.drawer") === null
    ) {
      initial = { ...initial, drawer: true };
    }
    if (initial.drawer && window.matchMedia("(max-width: 860px)").matches) {
      return {
        ...initial,
        drawer: false,
        ...(initial.surface === "reviews" ? { sheet: "full" as const } : {}),
      };
    }
    // На телефоне половина экрана — это 3-4 строки списка поверх карты,
    // которая на этом размере не читается. Любой surface поднимается во весь
    // экран; вниз он уходит тем же жестом/стрелкой (судья C-15 про карточку
    // повторения — то же правило распространяется на списки).
    // ui-lint-disable no-magic-number — брейкпоинт в matchMedia: CSS-переменные в медиа-запросе не подставляются
    if (
      initial.surface !== "none" &&
      window.matchMedia("(max-width: 640px)").matches
    ) {
      return { ...initial, sheet: "full" as const };
    }
    return initial;
  });
  const mutate = (next: (current: Shell) => Shell): void =>
    setShell((current) => {
      const updated = next(current);
      // Запоминаем drawer только на главной поверхности: шторки сами
      // закрывают его, и это не выбор человека.
      if (updated.surface === "none")
        localStorage.setItem("lth.drawer", updated.drawer ? "1" : "0");
      return updated;
    });
  const [reviewDeck, setReviewDeck] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [dueReviews, setDueReviews] = useState(0);
  /* шаги планов известны только из самого списка: шапка обязана назвать то же число,
     что человек увидит ниже, а не догадываться по счётчику рейла */
  const [planTotals, setPlanTotals] = useState<{
    plans: number;
    steps: number;
  } | null>(null);
  const counts = useRailCounts();
  const opened = shell.surface === "lesson" ? shell.session : null;
  const [draft, setDraft] = useState("");
  const [newKind, setNewKind] = useState<"teach" | "practice">("teach");
  const [brain, setBrain] = useState<{
    model: string | null;
    preset: string | null;
    thinking: string | null;
  }>({
    model: null,
    preset: null,
    thinking: null,
  });
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteOpenRef = useRef(false);
  paletteOpenRef.current = paletteOpen;
  // The capsule owns node search; the map only receives «focus this node».
  const [nodeQuery, setNodeQuery] = useState("");
  // the search answers late; a late answer must not answer for an older keystroke
  const searchSeq = useRef(0);
  const searchTimer = useRef<number | null>(null);
  const [nodeHits, setNodeHits] = useState<
    { id: string; title: string }[] | null
  >(null);
  const [focusOn, setFocusOn] = useState<
    { id: string; nonce: number } | undefined
  >(undefined);
  // the keydown listener is mounted once and must still see the current answer
  const helpOpenRef = useRef(false);
  helpOpenRef.current = helpOpen;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SideFilter>("all");
  const t = (key: string, vars?: Record<string, string>): string =>
    translate(lang, key, vars ?? {});

  useEffect(() => {
    const want = hashOf(shell);
    if (location.hash.replace(/^#/, "") !== want) location.hash = want;
  }, [shell]);

  useEffect(() => {
    const onHash = (): void =>
      setShell((current) => reconcileHash(current, location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const action = keyAction(event);
      if (action === "help") {
        event.preventDefault();
        setHelpOpen((v) => !v);
      } else if (action === "palette") {
        event.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (action === "new") {
        event.preventDefault();
        setShell((current) => openShell(current, "lessons"));
        setTimeout(
          () =>
            document
              .querySelector<HTMLTextAreaElement>(".desk textarea")
              ?.focus({ preventScroll: true }),
          0,
        );
      } else if (action === "feedDown" || action === "feedUp") {
        const body = document.querySelector<HTMLElement>(".sheet-body");
        if (body === null) return;
        const items = [...body.querySelectorAll<HTMLElement>(".feed > li")];
        const first = items[0];
        const last = items[items.length - 1];
        if (first === undefined || last === undefined) return;
        event.preventDefault();
        // Опорная линия — верх того контейнера, который действительно крутится.
        // В уроке лента живёт в .lesson-main, а .sheet-body не скроллится вовсе:
        // считали от него — «следующее» сообщение оказывалось за последним, и j
        // прыгал в конец ленты вместо шага.
        const scroller =
          body
            .querySelector<HTMLElement>(".feed")
            ?.closest<HTMLElement>(".lesson-main") ?? body;
        const line = scroller.getBoundingClientRect().top;
        // Шаг — по верху сообщения, а не по низу: короткое сообщение (одна строка)
        // целиком влезает в зазор «линия + 40», и на k оно же и выбиралось —
        // лента стояла на месте.
        if (action === "feedDown") {
          const next =
            items.find((el) => el.getBoundingClientRect().top > line + 6) ??
            last;
          next.scrollIntoView({ block: "start" });
        } else {
          const prev =
            [...items]
              .reverse()
              .find((el) => el.getBoundingClientRect().top < line - 6) ?? first;
          prev.scrollIntoView({ block: "start" });
        }
      } else if (action === "sheetUp" || action === "sheetDown") {
        event.preventDefault();
        setShell((current) =>
          current.surface === "none"
            ? current
            : stepSheet(current, action === "sheetUp" ? "up" : "down"),
        );
      } else if (action === "search") {
        event.preventDefault();
        document
          .querySelector<HTMLInputElement>(".capsule-search")
          ?.focus({ preventScroll: true });
      } else if (action === "blur") {
        (document.activeElement as HTMLElement | null)?.blur();
      } else if (action === "close" && paletteOpenRef.current) {
        setPaletteOpen(false);
      } else if (action === "close" && helpOpenRef.current) {
        setHelpOpen(false);
      } else if (action === "close") {
        setShell((current) =>
          current.surface !== "none"
            ? closeShell(current)
            : current.drawer
              ? setDrawer(current, false)
              : current,
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let alive = true;
    // The list refreshes on a tick. If there is nothing on screen yet we say
    // «loading»; if there is, the refresh runs behind it — otherwise every tick
    // would unmount the composer and steal the focus mid-sentence.
    setScreen(startLoad);
    api
      .sessions()
      .then(
        (sessions) =>
          alive &&
          setScreen((current) =>
            current.kind === "ready"
              ? { kind: "ready", sessions }
              : { kind: "ready", sessions },
          ),
      )
      .catch((error: unknown) => {
        if (!alive) return;
        // A wall that answers 401 is not a wall that is silent, and neither of them
        // is a wall that answers 500: the three say what to do differently.
        setScreen((current) => loadFailed(current, failureKind(error)));
      });
    return () => {
      alive = false;
    };
  }, [reload]);

  /* Открытая вкладка не замечает пересборки: две браузера на одном столе
     показывали два разных интерфейса, и человек сверял кадры вручную. Полоса
     говорит правду про тот код, который она сейчас рисует. */
  const [stale, setStale] = useState(false);
  useEffect(
    () =>
      watchUpdate(() => {
        // пока вкладка спрятана — перезагрузка безопасна: человек её не видит
        if (document.visibilityState === "hidden") window.location.reload();
        else setStale(true);
      }),
    [],
  );

  // A lesson's phase and the waiting flag change while the learner works in
  // it; the badge must not lie, so the list refreshes on a slow tick too.
  useEffect(() => {
    const timer = setInterval(() => setReload((n) => n + 1), 8000);
    return () => clearInterval(timer);
  }, []);

  const startFrom = (kind: "teach" | "practice"): void => {
    setNewKind(kind);
    setShell((current) => openShell(current, "lessons"));
    // Focus after the view swap has committed. No scroll: the desk lives at the
    // foot of the page, and scrolling to it hides the headline under the topbar.
    setTimeout(
      () =>
        document
          .querySelector<HTMLTextAreaElement>(".desk textarea")
          ?.focus({ preventScroll: true }),
      0,
    );
  };
  const toCards = (): void => {
    setReviewDeck(null);
    setShell((current) => openShell(current, "reviews"));
  };

  const create = async (): Promise<void> => {
    const title = draft.trim();
    if (title === "") return;
    setDraft("");
    const { id } = await api.createSession(title, newKind);
    // the row list must learn about the new lesson before the sheet asks it for a title
    setReload((n) => n + 1);
    // the desk's brain choice belongs to the lesson from its very first turn
    if (
      brain.model !== null ||
      brain.preset !== null ||
      brain.thinking !== null
    ) {
      await api
        .setModel(id, brain.model, brain.thinking, brain.preset)
        .catch(() => undefined);
    }
    setShell((current) => openShell(current, "lesson", id));
  };

  const rename = (id: string, current: string): void => {
    const title = window.prompt(t("session.rename.ask"), current);
    if (title === null || title.trim() === "" || title.trim() === current)
      return;
    api
      .renameSession(id, title.trim())
      .then(() => setReload((n) => n + 1))
      .catch((error: unknown) => window.alert(describeError(error, t)));
  };

  const remove = (id: string, title: string): void => {
    if (!window.confirm(`${t("session.delete.ask")} ${title}?`)) return;
    api
      .deleteSession(id)
      .then(() => {
        if (opened === id) open(null);
        setReload((n) => n + 1);
      })
      .catch((error: unknown) => window.alert(describeError(error, t)));
  };

  const open = (id: string | null): void => {
    setShell((current) =>
      id === null ? closeShell(current) : openShell(current, "lesson", id),
    );
    setReload((n) => n + 1);
  };

  /* В v2 поиск один на все два списка: полоса над картой ищет узлы и уроки
     (шаблон, «Поиск по узлам и урокам»), своё поле в рейле больше не нужно. */
  const railQuery = look === "v2" ? nodeQuery : query;
  /* «ждёт ответа» — урок, который ждёт хода человека, а не карточка повторения:
     подвал рейла и строка списка обязаны называть одно и то же число */
  const waitingSessions =
    screen.kind === "ready"
      ? screen.sessions.filter((row) => row.waiting === 1).length
      : 0;
  const visible = useMemo(
    () =>
      screen.kind === "ready"
        ? filterSessions(screen.sessions, railQuery, filter)
        : [],
    [screen, railQuery, filter],
  );

  const active: Surface | "graph" =
    shell.surface === "none"
      ? "graph"
      : shell.surface === "lesson"
        ? "lessons"
        : shell.surface;
  const openedRow =
    opened === null || screen.kind !== "ready"
      ? null
      : (screen.sessions.find((s) => s.id === opened) ?? null);
  const sheetLabel =
    shell.surface === "lesson"
      ? (openedRow?.title ?? t("nav.lessons"))
      : shell.surface === "reviews"
        ? t("nav.reviews")
        : shell.surface === "decks"
          ? t("nav.decks")
          : shell.surface === "chains"
            ? t("nav.chains")
            : shell.surface === "plans"
              ? t("nav.plans")
              : shell.surface === "settings"
                ? t("settings.title")
                : t("nav.lessons");

  /* шапка листа говорит, что в нём лежит, до первой прокрутки: числа те же,
     что считает рейл, склонение выбирает pluralForm («1 план», «5 планов») */
  const sheetEyebrow =
    counts === null
      ? undefined
      : shell.surface === "plans"
        ? planTotals === null
          ? t(`count.plan.${pluralForm(counts.plans)}`, {
              n: String(counts.plans),
            })
          : `${t(`count.plan.${pluralForm(planTotals.plans)}`, { n: String(planTotals.plans) })} · ${t(
              `count.step.${pluralForm(planTotals.steps)}`,
              { n: String(planTotals.steps) },
            )}`
        : shell.surface === "reviews"
          ? t("sheet.eyebrow.reviews", { n: String(counts.due ?? 0) })
          : shell.surface === "chains"
            ? `${t(`count.chain.${pluralForm(counts.chains)}`, { n: String(counts.chains) })} · ${t(`count.node.${pluralForm(counts.nodes)}`, { n: String(counts.nodes) })}`
            : undefined;
  const sheetMeta =
    shell.surface === "plans" ? (
      <span className="meta-note">{t("plans.hint")}</span>
    ) : undefined;

  return (
    /* поверхность в атрибуте: карта следит за ним и примеряет мир в
       видимую полосу, когда справа садится панель */
    <div className="shell map-shell" data-surface={shell.surface}>
      {helpOpen && (
        <ShortcutsOverlay t={t} onClose={() => setHelpOpen(false)} />
      )}
      {paletteOpen && (
        <Palette
          t={t}
          sessions={screen.kind === "ready" ? screen.sessions : []}
          actions={[
            {
              id: "new",
              label: t("palette.new"),
              run: () => {
                mutate((current) => openShell(current, "lessons"));
                setTimeout(
                  () =>
                    document
                      .querySelector<HTMLTextAreaElement>(".desk textarea")
                      ?.focus({ preventScroll: true }),
                  0,
                );
              },
            },
            {
              id: "graph",
              label: t("nav.graph"),
              run: () => mutate((current) => closeShell(current)),
            },
            {
              id: "lessons",
              label: t("nav.lessons"),
              run: () => mutate((current) => openShell(current, "lessons")),
            },
            {
              id: "reviews",
              label: t("nav.reviews"),
              run: () => mutate((current) => openShell(current, "reviews")),
            },
            {
              id: "decks",
              label: t("nav.decks"),
              run: () => mutate((current) => openShell(current, "decks")),
            },
            {
              id: "chains",
              label: t("nav.chains"),
              run: () => mutate((current) => openShell(current, "chains")),
            },
            {
              id: "plans",
              label: t("nav.plans"),
              run: () => mutate((current) => openShell(current, "plans")),
            },
            {
              id: "settings",
              label: t("settings.title"),
              run: () => mutate((current) => openShell(current, "settings")),
            },
          ]}
          onPickLesson={(id) =>
            mutate((current) => openShell(current, "lesson", id))
          }
          onPickNode={(id) => {
            mutate((current) => closeShell(current));
            setFocusOn({ id, nonce: Date.now() });
          }}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      <div className="stage">
        {/* One pill over the map: find a node, and a handle to the list of lessons.
          The band of chrome that used to sit across the top lived here — the map
          is the screen, so the chrome floats over it or goes into the drawer. */}
        <div className="capsule" role="search">
          <Icon name="search" className="capsule-icon" />
          {/* uncontrolled on purpose: React touching value/defaultValue on every
            keystroke resets the caret and scrambles fast typing */}
          {/* uncontrolled: React writing value on every keystroke fights the browser
            over the caret; the async search is debounced so its commit never lands
            mid-word — a commit under the caret lands as scrambled letters */}
          <input
            className="capsule-search"
            type="search"
            placeholder={t("graph.search.ph")}
            aria-label={t("graph.search")}
            autoComplete="off"
            onChange={(event) => {
              const q = event.target.value;
              setNodeQuery(q);
              if (searchTimer.current !== null)
                window.clearTimeout(searchTimer.current);
              const seq = ++searchSeq.current;
              if (q.trim() === "") {
                setNodeHits([]);
                return;
              }
              searchTimer.current = window.setTimeout(() => {
                void api
                  .search(q)
                  .then((r) => {
                    if (seq === searchSeq.current) setNodeHits(r.results ?? []);
                  })
                  .catch(() => {
                    if (seq === searchSeq.current) setNodeHits([]);
                  });
              }, 250);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setNodeQuery("");
                setNodeHits(null);
                return;
              }
              if (event.key !== "Enter") return;
              const first = (nodeHits ?? [])[0];
              if (first === undefined) return;
              // Enter walks the camera to the strongest hit — the map answers, the
              // screen does not change.
              setFocusOn({ id: first.id, nonce: Date.now() });
            }}
          />
          {/* подсказка клавиши: сама клавиша работает (lib/keys.ts), chip —
            только её описание; пока человек печатает, подсказку съедает счётчик */}
          {nodeQuery.trim() === "" && (
            <kbd className="capsule-slash" aria-hidden="true">
              /
            </kbd>
          )}
          <span className="capsule-hits" aria-live="polite">
            {nodeQuery.trim() !== "" && nodeHits !== null
              ? nodeHits.length === 0
                ? t("graph.search.none")
                : t("graph.search.hits", { count: String(nodeHits.length) })
              : ""}
          </span>
          <button
            type="button"
            className="icon-btn capsule-menu"
            aria-label={t("nav.menu")}
            data-hint={t("hint.menu")}
            aria-expanded={shell.drawer}
            onClick={() =>
              mutate((current) => setDrawer(current, !current.drawer))
            }
          >
            <Icon name="menu" />
          </button>
          {nodeQuery.trim() !== "" &&
            nodeHits !== null &&
            nodeHits.length > 0 && (
              <ul
                className="capsule-results"
                role="listbox"
                aria-label={t("graph.search")}
              >
                {nodeHits.slice(0, 6).map((hit, index) => (
                  <li key={hit.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === 0}
                      className={
                        index === 0
                          ? "capsule-result is-picked"
                          : "capsule-result"
                      }
                      onClick={() => {
                        setFocusOn({ id: hit.id, nonce: Date.now() });
                        setNodeQuery("");
                        setNodeHits(null);
                      }}
                    >
                      <span className="capsule-result-title">
                        {caption(hit.title)}
                      </span>
                      {index === 0 && (
                        <kbd className="capsule-result-hint">↵</kbd>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
        {stale && (
          <p className="update-band" role="status">
            <span>{t("update.available")}</span>
            <button
              className="btn-ghost"
              onClick={() => window.location.reload()}
            >
              {t("update.reload")}
            </button>
          </p>
        )}
        {/* The map never unmounts: camera, zoom and the chosen region survive every sheet.
          It is the main region of the app — sheets are dialogs over it, not the page. */}
        <main className="map-home">
          <Boundary
            fallback={
              <p
                className="state state-error"
                style={{ padding: "var(--space-6)" }}
              >
                {t("graph.error")}
              </p>
            }
          >
            {/* exactOptionalPropertyTypes: no focus request is «undefined», it is absent. */}
            <Graph
              lang={lang}
              theme={theme}
              {...(focusOn === undefined ? {} : { focusOn })}
              {...(counts === null ? {} : { lessonCount: counts.lessons })}
              toolbarExtra={
                <button
                  type="button"
                  className="map-pill"
                  aria-current={shell.surface === "chains" ? "page" : undefined}
                  onClick={() =>
                    mutate((current) => openShell(current, "chains"))
                  }
                >
                  <Icon name="chain" />
                  {t("nav.chains")}
                </button>
              }
            />
          </Boundary>
        </main>

        {/* The map answers from below: what do you want to learn — teach me or
          send me to practice, on this brain, at this thinking level. */}
        {shell.surface === "none" && (
          <form
            className="home-composer"
            aria-label={t("home.ask")}
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            {/* в v2 карточка вопроса — один вопрос без шапки-счётчика: «ждёт
              ответа» и «к повтору» читаются в рейле, откуда их и открывают */}
            {look === "v2" ? null : (
              <HomeToday
                t={t}
                waiting={
                  (screen.kind === "ready" ? screen.sessions : []).filter(
                    (s) => s.waiting === 1,
                  ).length
                }
                onOpenReviews={() =>
                  mutate((current) => openShell(current, "reviews"))
                }
                onOpenLessons={() =>
                  mutate((current) => openShell(current, "lessons"))
                }
              />
            )}
            <div className="home-composer-row">
              <input
                value={draft}
                placeholder={t("home.ask")}
                aria-label={t("home.ask")}
                autoComplete="off"
                onChange={(event) => setDraft(event.target.value)}
              />
            </div>
            <div className="home-composer-chips">
              <span
                className="home-modes"
                role="group"
                aria-label={t("home.modes")}
              >
                <button
                  type="button"
                  className={
                    newKind === "teach" ? "mode-chip mode-on" : "mode-chip"
                  }
                  aria-pressed={newKind === "teach"}
                  onClick={() => setNewKind("teach")}
                >
                  {t("home.teach")}
                </button>
                <span className="mode-sep" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  className={
                    newKind === "practice" ? "mode-chip mode-on" : "mode-chip"
                  }
                  aria-pressed={newKind === "practice"}
                  onClick={() => setNewKind("practice")}
                >
                  {t("home.practice")}
                </button>
              </span>
              <DictateButton
                t={t}
                onText={(heard) =>
                  setDraft((current) =>
                    current === "" ? heard : `${current} ${heard}`,
                  )
                }
              />
              <ModelMenu
                model={brain.model}
                preset={brain.preset}
                onPick={(model, preset) =>
                  setBrain({ ...brain, model, preset })
                }
                t={t}
              />
              <label className="home-think">
                {t("lesson.thinking")}
                <select
                  value={brain.thinking ?? ""}
                  onChange={(event) =>
                    setBrain({
                      ...brain,
                      thinking:
                        event.target.value === "" ? null : event.target.value,
                    })
                  }
                >
                  <option value="">{t("lesson.thinking.default")}</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
              </label>
              <span className="home-chips-grow" aria-hidden="true" />
              <button
                type="submit"
                className="home-start"
                disabled={draft.trim() === ""}
                aria-label={t("lesson.send")}
                title={t("hint.send")}
                data-hint={t("hint.send")}
              >
                <Icon name="enter" />
                <span>{t("home.start")}</span>
              </button>
            </div>
          </form>
        )}

        <Sidebar
          drawerOpen={shell.drawer}
          look={look}
          counts={counts}
          queueMeta={waitingMeta(lang, waitingSessions, t)}
          active={active}
          onChains={() => mutate((c) => openShell(c, "chains"))}
          menu={
            <>
              {/* шапка панели: бренд и сворачивание — действия самой панели,
                им место у её края, а не посередине списка */}
              <div className="brand-row">
                {/* знак лука перед именем: панель называется так же, как раздел,
                  и опознаётся по силуэту, а не по тексту (шаблон .brand-mark) */}
                <Icon name="graph" className="brand-mark" />
                <h1 className="brand">{t("app.title")}</h1>
                <button
                  className="rail-collapse"
                  aria-label={t("rail.collapse")}
                  title={t("rail.collapse")}
                  onClick={() => mutate((c) => setDrawer(c, false))}
                >
                  <Icon name="menu" />
                </button>
              </div>
              <nav className="drawer-nav" aria-label={t("app.title")}>
                <button
                  className={
                    active === "lessons"
                      ? "drawer-link drawer-link-on"
                      : "drawer-link"
                  }
                  aria-current={active === "lessons" ? "page" : undefined}
                  onClick={() => mutate((c) => openShell(c, "lessons"))}
                >
                  <Icon name="book" className="nav-icon" />
                  <span className="nav-label">{t("nav.lessons")}</span>
                  <Count value={counts?.lessons} />
                </button>
                <button
                  className={
                    active === "graph"
                      ? "drawer-link drawer-link-on"
                      : "drawer-link"
                  }
                  aria-current={active === "graph" ? "page" : undefined}
                  onClick={() => mutate((c) => setDrawer(closeShell(c), false))}
                >
                  <Icon name="graph" className="nav-icon" />
                  <span className="nav-label">{t("nav.graph")}</span>
                  <Count value={counts?.nodes} />
                </button>
                <button
                  className={
                    active === "decks"
                      ? "drawer-link drawer-link-on"
                      : "drawer-link"
                  }
                  aria-current={active === "decks" ? "page" : undefined}
                  onClick={() => mutate((c) => openShell(c, "decks"))}
                >
                  <Icon name="stack" className="nav-icon" />
                  <span className="nav-label">{t("nav.decks")}</span>
                  <Count value={counts?.decks} />
                </button>
                <button
                  className={
                    active === "plans"
                      ? "drawer-link drawer-link-on"
                      : "drawer-link"
                  }
                  aria-current={active === "plans" ? "page" : undefined}
                  onClick={() => mutate((c) => openShell(c, "plans"))}
                >
                  <Icon name="frame" className="nav-icon" />
                  <span className="nav-label">{t("nav.plans")}</span>
                  <Count value={counts?.plans} />
                </button>
                <button
                  className={
                    active === "reviews"
                      ? "drawer-link drawer-link-on"
                      : "drawer-link"
                  }
                  aria-current={active === "reviews" ? "page" : undefined}
                  onClick={() => {
                    setReviewDeck(null);
                    mutate((c) => openShell(c, "reviews"));
                  }}
                >
                  <Icon name="clock" className="nav-icon" />
                  <span className="nav-label">{t("nav.reviews")}</span>
                  <Count value={counts?.due ?? dueReviews} urgent />
                </button>
              </nav>
              {/* язык и тема живут в «Настройках»: панели они не навигация,
                а посередине меню выглядели чужими */}
            </>
          }
          t={t}
          onStart={startFrom}
          onCards={toCards}
          onSettings={() => mutate((c) => openShell(c, "settings"))}
          rename={rename}
          remove={remove}
          query={query}
          setQuery={setQuery}
          filter={filter}
          setFilter={setFilter}
          screen={screen}
          onRetry={() => setReload((n) => n + 1)}
          visible={visible}
          opened={opened}
          open={open}
        />

        {shell.surface !== "none" && (
          <Sheet
            key={shell.surface}
            label={sheetLabel}
            closeLabel={t("keys.close")}
            backLabel={t("sheet.back")}
            eyebrow={sheetEyebrow}
            meta={sheetMeta}
            toolLabels={{
              collapse: t("sheet.tool.collapse"),
              expand: t("sheet.tool.expand"),
              wide: t("sheet.tool.wide"),
              narrow: t("sheet.tool.narrow"),
            }}
            state={shell.sheet}
            peekNote={
              shell.surface === "lesson" && openedRow !== null
                ? t(`phase.${openedRow.phase}`)
                : undefined
            }
            compact={shell.surface === "lesson"}
            onState={(state) => mutate((c) => setSheet(c, state))}
            onClose={() => mutate(closeShell)}
          >
            {shell.surface === "chains" && (
              <Chains
                t={(key, vars) => t(key, vars ?? {})}
                onOpenSession={(id) =>
                  mutate((c) => openShell(c, "lesson", id))
                }
                onError={(message) => window.alert(message)}
              />
            )}
            {shell.surface === "plans" && (
              <Plans
                t={(key, vars) => t(key, vars ?? {})}
                onTotals={setPlanTotals}
                onPickNode={(id) => {
                  mutate((current) => closeShell(current));
                  setFocusOn({ id, nonce: Date.now() });
                }}
                onStudy={(title) => {
                  void api.createSession(title, "teach").then(({ id }) => {
                    setReload((n) => n + 1);
                    mutate((current) => openShell(current, "lesson", id));
                  });
                }}
                onError={(message) => window.alert(message)}
              />
            )}
            {shell.surface === "settings" && (
              <SettingsPanel
                t={t}
                lang={lang}
                setLang={setLang}
                presets={presets}
                setPresets={setPresets}
                theme={theme}
                setTheme={setTheme}
                appearance={appearance}
                setAppearance={setAppearance}
                look={look}
                setLook={setLook}
              />
            )}
            {shell.surface === "lesson" && shell.session !== null && (
              <Lesson
                sessionId={shell.session}
                lang={lang}
                title={openedRow?.title ?? null}
                waiting={waitingSessions}
                /* вердикт известен раньше следующего опроса: рейл, полоса и шапка
                 пересчитываются по нему сразу, а не живут восьмью секундами лжи */
                onActivity={() => setReload((n) => n + 1)}
                onBack={() => open(null)}
              />
            )}
            {shell.surface === "reviews" && (
              /* a deck-filtered queue must not masquerade as the global badge count */
              <Reviews
                t={t}
                onCount={(n) => {
                  if (reviewDeck === null) setDueReviews(n);
                }}
                /* пустая очередь не тупик: «К уроку» ведёт в тот урок, что уже открыт
                 или ждёт хода, а когда урока нет — в список уроков */
                onGoLesson={() => {
                  const target =
                    visible.find((row) => row.waiting === 1) ?? visible[0];
                  if (target === undefined)
                    mutate((c) => openShell(c, "lessons"));
                  else mutate((c) => openShell(c, "lesson", target.id));
                }}
                {...(reviewDeck === null
                  ? {}
                  : { deckId: reviewDeck.id, deckTitle: reviewDeck.title })}
              />
            )}
            {shell.surface === "decks" && (
              <Decks
                t={t}
                onReview={(id, title) => {
                  setReviewDeck({ id, title });
                  mutate((c) => openShell(c, "reviews"));
                }}
              />
            )}
            {shell.surface === "lessons" && (
              <>
                {screen.kind === "loading" && (
                  <StateScreen state="loading" t={t} />
                )}
                {screen.kind === "error" && (
                  <StateScreen
                    state={screen.reason}
                    t={t}
                    onRetry={() => setReload((n) => n + 1)}
                  />
                )}
                {screen.kind === "ready" && (
                  <LessonEmpty
                    t={t}
                    draft={draft}
                    kind={newKind}
                    setKind={setNewKind}
                    setDraft={setDraft}
                    create={create}
                    waiting={screen.sessions
                      .filter(
                        (s) => s.waiting === 1 && s.title !== REVIEWS_TITLE,
                      )
                      .slice(0, 5)}
                    open={open}
                    brain={brain}
                    setBrain={setBrain}
                  />
                )}
              </>
            )}
          </Sheet>
        )}
      </div>
    </div>
  );
}

type SidebarProps = {
  drawerOpen: boolean;
  look: string;
  active: Surface | "graph";
  /** Brand, sections, language and theme: whatever used to be a band across the
   * top of the screen now rides at the head of the drawer. */
  menu: React.ReactNode;
  onChains: () => void;
  t: PanelT;
  onStart: (kind: "teach" | "practice") => void;
  onCards: () => void;
  onSettings: () => void;
  rename: (id: string, current: string) => void;
  remove: (id: string, title: string) => void;
  query: string;
  setQuery: (value: string) => void;
  filter: SideFilter;
  setFilter: (value: SideFilter) => void;
  screen: Screen;
  counts: RailCounts | null;
  queueMeta: string;
  onRetry: () => void;
  visible: SessionRow[];
  opened: string | null;
  open: (id: string | null) => void;
};

/** Background agents, where the reference keeps them: at the foot of the rail,
 * so an unfinished thought is visible while you read the lesson. Counts and
 * ages only — no cost is shown, because per-job cost is not measured, and an
 * unmeasured number would be a lie with a dollar sign. */
/* Живые числа вместо угля: «к повтору» — сегодняшняя очередь, «узлов» —
   покрыто картой. Подвал рейла (статы + настройки) прижат к низу, уголь
   собирается над ним одной осмысленной щелью. */
/* «Сегодня»: карта не должна выглядеть холодной, когда есть что делать.
   Одна строка над композером: к повтору и ждут ответа; при нуле молчит. */
function HomeToday(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  waiting: number;
  onOpenReviews: () => void;
  onOpenLessons: () => void;
}): React.ReactElement | null {
  const [due, setDue] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    api
      /* «к повтору» = карточки, открытые сейчас (долг + новые): ровно то, что
         человек увидит в очереди. Прогноз по дням — другая цифра, и живёт она на
         странице статистики под своим именем (m-09) */
      .reviewCount()
      .then((r) => {
        if (live) setDue(r.due);
      })
      .catch(() => {
        /* без цифр строки нет */
      });
    return () => {
      live = false;
    };
  }, []);
  if (due === null || (due === 0 && props.waiting === 0)) return null;
  return (
    <div className="home-today" role="status">
      {due > 0 && (
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={props.onOpenReviews}
        >
          {props.t("home.today.due", { n: String(due) })}
        </button>
      )}
      {props.waiting > 0 && (
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={props.onOpenLessons}
        >
          {props.t("home.today.waiting", { n: String(props.waiting) })}
        </button>
      )}
    </div>
  );
}

/** Живые числа рейла (шаблон, «Разделы» со счётчикам): один опрос на весь бок —
 * уроки, узлы, колоды, планы, очередь, цепочки. Счётчики меняются редко, и
 * опрос раз в минуту честнее, чем цифры, которые протухли на весь сеанс. */
export type RailCounts = {
  lessons: number;
  nodes: number;
  decks: number;
  plans: number;
  due: number;
  chains: number;
};

export function useRailCounts(): RailCounts | null {
  const [counts, setCounts] = useState<RailCounts | null>(null);
  useEffect(() => {
    let live = true;
    const pull = async (): Promise<void> => {
      try {
        const [sessions, graph, decks, roadmaps, queue, chains] =
          await Promise.all([
            api.sessions(),
            api.graph(),
            api.decks(),
            api.roadmaps(),
            api.reviewQueue(),
            api.chains(),
          ]);
        if (!live) return;
        setCounts({
          lessons: sessions.length,
          nodes: graph.nodes.length,
          decks: decks.decks.length,
          plans: roadmaps.roadmaps.length,
          due: queue.cards.length,
          chains: chains.chains.length,
        });
      } catch {
        /* мир без базы — счётчики молчат */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return counts;
}

/** «1 ждёт ответа» / «3 ждут ответа» — русское склоннение, а не «1 ждёт». */
export function waitingMeta(
  lang: Lang,
  n: number,
  t: (key: string, vars?: Record<string, string>) => string,
): string {
  if (n === 0) return t("rail.meta.idle");
  const one = n % 10 === 1 && n % 100 !== 11;
  return t(one ? "rail.meta.waiting" : "rail.meta.waiting.many", {
    n: String(n),
  });
}

/** Счётчик в строке раздела (шаблон): число прижимается к правому краю, 0 —
 * тихий, а не пропавший: «ноль колод» — тоже факт, который надо видеть. */
function Count(props: {
  value: number | undefined;
  urgent?: boolean;
}): React.ReactElement | null {
  if (props.value === undefined) return null;
  return (
    <span
      className={
        props.urgent && props.value > 0 ? "nav-count nav-count-on" : "nav-count"
      }
    >
      {props.value}
    </span>
  );
}

function RailStats() {
  const [stats, setStats] = useState<{ due: number; nodes: number } | null>(
    null,
  );
  const [lang] = useLang();
  useEffect(() => {
    let live = true;
    const pull = async () => {
      try {
        const [queue, graph] = await Promise.all([
          api.reviewQueue(),
          api.graph(),
        ]);
        if (live)
          setStats({ due: queue.cards.length, nodes: graph.nodes.length });
      } catch {
        /* мир без базы — подвал молчит */
      }
    };
    void pull();
    return () => {
      live = false;
    };
  }, []);
  if (!stats) return null;
  return (
    <p className="rail-stats">
      {translate(lang, "rail.stats.due", { n: String(stats.due) })} ·{" "}
      {translate(lang, "rail.stats.nodes", { n: String(stats.nodes) })}
    </p>
  );
}

type PanelT = (key: string, vars?: Record<string, string>) => string;

function AgentsPanel(props: { t: PanelT }): React.ReactElement {
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  /* подвал рейла читается одной строкой; список задач — по требованию */
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = (): void => {
      api
        .jobs()
        .then((r) => alive && setJobs(r.jobs))
        .catch(() => alive && setJobs([]));
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const active = (jobs ?? []).filter(
    (j) => j.status === "queued" || j.status === "running",
  );
  const status =
    jobs === null
      ? ""
      : active.length === 0
        ? props.t("agents.empty")
        : props.t("agents.running", { n: String(active.length) });
  return (
    <div className="agents-panel">
      <button
        className="agents-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          <b>{props.t("agents.foot")}</b> {status}
        </span>
        <span className="tab-badge" hidden={active.length === 0}>
          {active.length}
        </span>
      </button>
      {open && (
        <ul
          className="agents-list"
          tabIndex={0}
          aria-label={props.t("agents.title")}
        >
          {(jobs ?? []).slice(0, 5).map((job) => (
            <li key={job.id} className={`agent-row agent-${job.status}`}>
              <span className="plugin-name">
                {job.session_title ?? job.instruction}
              </span>
              <span className="plugin-meta">
                {props.t(`jobs.${job.status}`)}
                {" · "}
                {formatWhen(job.created_at, Date.now(), props.t)}
              </span>
            </li>
          ))}
          {jobs !== null && jobs.length === 0 && (
            <li className="state">{props.t("agents.empty")}</li>
          )}
        </ul>
      )}
    </div>
  );
}

function Sidebar(props: SidebarProps): React.ReactElement {
  const now = Date.now();
  const t = props.t;
  const queueActs = (
    <span className="queue-actions">
      <button
        className="queue-act"
        aria-label={t("rail.cards")}
        title={t("rail.cards")}
        onClick={props.onCards}
      >
        <Icon name="stack" />
      </button>
      <button
        className="queue-act"
        aria-label={t("rail.new")}
        title={t("rail.new")}
        onClick={() => props.onStart("teach")}
      >
        <Icon name="plus" />
      </button>
    </span>
  );
  const sessionList = (
    <ul className="sessions">
      {props.visible.flatMap((session, index) => {
        // the rail is a shelf, not a log: groups of the same-looking rows get
        // a caption anchor, the way the Raycast panel names «Fallback Commands».
        // Одна группа — подписи нет: в рейле шаблона строка стоит сразу за
        // фильтром, служебное слово над всем списком читалось как заголовок.
        const day = 24 * 3600 * 1000;
        const isFresh = (at: string): boolean => Date.parse(at) > now - day;
        const fresh = isFresh(session.updated_at);
        const prev = props.visible[index - 1];
        const twoGroups =
          props.visible.some((row) => isFresh(row.updated_at)) &&
          props.visible.some((row) => !isFresh(row.updated_at));
        const caption =
          twoGroups && (index === 0 || isFresh(prev!.updated_at) !== fresh);
        return [
          ...(caption
            ? [
                <li className="list-caption" key={`cap-${session.id}`}>
                  {props.t(
                    fresh ? "sessions.group.fresh" : "sessions.group.older",
                  )}
                </li>,
              ]
            : []),
          <li key={session.id}>
            <button
              className={
                session.id === props.opened
                  ? "session-link session-link-on"
                  : "session-link"
              }
              onClick={() => props.open(session.id)}
            >
              <span className="session-title">{session.title}</span>
              <span className="session-meta">
                <span>{props.t(`phase.${session.phase}`)}</span>
                <span>{formatWhen(session.updated_at, now, props.t)}</span>
                {session.waiting === 1 && (
                  <span className="session-waiting">
                    {props.t("sessions.waiting")}
                  </span>
                )}
              </span>
            </button>
            <span className="session-actions">
              <button
                className="icon-btn"
                aria-label={props.t("session.rename")}
                onClick={() => props.rename(session.id, session.title)}
              >
                <Icon name="pencil" />
              </button>
              <button
                className="icon-btn"
                aria-label={props.t("session.delete")}
                onClick={() => props.remove(session.id, session.title)}
              >
                <Icon name="trash" />
              </button>
            </span>
          </li>,
        ];
      })}
    </ul>
  );
  const queueBody = (
    <>
      {/* в v2 поиск один — полоса над картой, которая ищет и узлы, и уроки;
          второе поле в рейле читалось как второй поиск за те же данные */}
      {props.look === "v2" ? null : (
        <input
          className="search"
          aria-label={props.t("sessions.search")}
          value={props.query}
          placeholder={props.t("sessions.search")}
          onChange={(event) => props.setQuery(event.target.value)}
        />
      )}
      <div
        className="filters"
        role="group"
        aria-label={props.t("sessions.filters")}
      >
        <button
          className={props.filter === "all" ? "tab tab-on" : "tab"}
          aria-pressed={props.filter === "all"}
          onClick={() => props.setFilter("all")}
        >
          {props.t("sessions.filter.all")}
        </button>
        <button
          className={props.filter === "waiting" ? "tab tab-on" : "tab"}
          aria-pressed={props.filter === "waiting"}
          onClick={() => props.setFilter("waiting")}
        >
          {props.t("sessions.filter.waiting")}
        </button>
        <button
          className={props.filter === "practice" ? "tab tab-on" : "tab"}
          aria-pressed={props.filter === "practice"}
          onClick={() => props.setFilter("practice")}
        >
          {props.t("sessions.filter.practice")}
        </button>
      </div>
      {props.screen.kind === "ready" && props.screen.stale !== undefined && (
        <p className="refresh-error" role="status">
          <span>{props.t(`state.${props.screen.stale}`)}</span>
          <button className="btn-ghost btn-sm" onClick={() => props.onRetry()}>
            {props.t("state.retry")}
          </button>
        </p>
      )}
      {props.screen.kind === "ready" && props.visible.length === 0 && (
        <p className="state">{props.t("sessions.empty")}</p>
      )}
      {sessionList}
      {props.look === "v2" ? null : <AgentsPanel t={props.t} />}
    </>
  );
  if (props.look === "v2") {
    return (
      <aside
        className={`sidebar sidebar-v2${props.drawerOpen ? " sidebar-open" : ""}`}
      >
        <div className="v2-nav">
          {props.menu}
          <nav className="drawer-nav" aria-label={t("nav.chains")}>
            <button
              className={
                props.active === "chains"
                  ? "drawer-link drawer-link-on"
                  : "drawer-link"
              }
              aria-current={props.active === "chains" ? "page" : undefined}
              onClick={props.onChains}
            >
              <Icon name="graph" className="nav-icon" />
              <span className="nav-label">{t("nav.chains")}</span>
              <Count value={props.counts?.chains} />
            </button>
            <button
              className={
                props.active === "settings"
                  ? "drawer-link drawer-link-on"
                  : "drawer-link"
              }
              aria-current={props.active === "settings" ? "page" : undefined}
              onClick={props.onSettings}
            >
              <Icon name="gear" className="nav-icon" />
              <span className="nav-label">{t("settings.title")}</span>
            </button>
          </nav>
        </div>
        <div className="v2-queue">
          {/* строка раздела (шаблон): имя списка слева, сколько уроков ждёт
              ответа справа, команды списка — в конце строки */}
          <div className="rail-section-title">
            <span>{t("nav.lessons")}</span>
            <span className="rail-section-meta">{props.queueMeta}</span>
            {queueActs}
          </div>
          {queueBody}
          <div className="rail-foot">
            <RailStats />
            <AgentsPanel t={props.t} />
          </div>
        </div>
      </aside>
    );
  }
  return (
    <aside className={props.drawerOpen ? "sidebar sidebar-open" : "sidebar"}>
      {props.menu}
      {/* очередь с шапкой и своими командами — список не продолжается в меню */}
      <div className="queue-head">
        <h2>{t("nav.lessons")}</h2>
        {queueActs}
      </div>
      {queueBody}
      <RailStats />
      <button className="rail-action rail-settings" onClick={props.onSettings}>
        <Icon name="gear" className="nav-icon" />
        <span className="nav-label">{t("settings.title")}</span>
      </button>
    </aside>
  );
}

/** The empty right pane is a desk, not a poster: it offers the act of starting
 * and what already waits for an answer. */
/** What a new session is: a lesson that builds understanding or a practice
 * session that drives the task. The phase machine is shared; the teacher's
 * briefing differs by this one choice. */
function KindPicker(props: {
  kind: "teach" | "practice";
  setKind: (kind: "teach" | "practice") => void;
  t: (key: string) => string;
}): React.ReactElement {
  return (
    <div
      className="kind-picker"
      role="group"
      aria-label={props.t("lesson.kind")}
    >
      {(["teach", "practice"] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          className={props.kind === kind ? "tab tab-on" : "tab"}
          onClick={() => props.setKind(kind)}
        >
          {props.t(`kind.${kind}`)}
        </button>
      ))}
    </div>
  );
}

function LessonEmpty(props: {
  t: (key: string) => string;
  draft: string;
  kind: "teach" | "practice";
  setKind: (kind: "teach" | "practice") => void;
  setDraft: (value: string) => void;
  create: () => Promise<void>;
  waiting: SessionRow[];
  open: (id: string) => void;
  brain: {
    model: string | null;
    preset: string | null;
    thinking: string | null;
  };
  setBrain: (brain: {
    model: string | null;
    preset: string | null;
    thinking: string | null;
  }) => void;
}): React.ReactElement {
  const field = useRef<HTMLTextAreaElement>(null);
  // Focus once on mount, without yanking the page down to the foot of the column.
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);
  const send = (): void => {
    if (props.draft.trim() !== "") void props.create();
  };
  return (
    <>
      <div className="lesson-empty">
        <p className="empty-caption">{props.t("empty.heading")}</p>
        <p className="hint">{props.t("empty.hint")}</p>
        {props.waiting.length > 0 && (
          <>
            <p className="hint">{props.t("empty.waiting")}</p>
            <div className="waiting-list">
              {props.waiting.map((session) => (
                <button
                  key={session.id}
                  className="session-link"
                  onClick={() => props.open(session.id)}
                >
                  <span className="session-title">{session.title}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {/* The composer is where the app is entered, in both meanings. Enter
       * creates; the kind switch sits under the field like the model chips
       * of the reference — the act first, its modifiers below. */}
      <form
        className="desk"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <div className="desk-row">
          <textarea
            ref={field}
            rows={1}
            aria-label={props.t("sessions.placeholder")}
            placeholder={props.t("sessions.placeholder")}
            value={props.draft}
            onChange={(event) => props.setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          <button
            className="btn-primary btn-send"
            type="submit"
            disabled={props.draft.trim() === ""}
            aria-label={props.t("sessions.add")}
          >
            <Icon name="send" />
          </button>
        </div>
        <div className="desk-chips">
          <KindPicker kind={props.kind} setKind={props.setKind} t={props.t} />
          <label className="desk-brain">
            {props.t("lesson.model")}{" "}
            <ModelMenu
              model={props.brain.model}
              preset={props.brain.preset}
              t={props.t}
              onPick={(model, preset) =>
                props.setBrain({ ...props.brain, model, preset })
              }
            />
          </label>
          <label className="desk-brain">
            {props.t("lesson.thinking")}{" "}
            <select
              value={props.brain.thinking ?? ""}
              onChange={(event) =>
                props.setBrain({
                  ...props.brain,
                  thinking:
                    event.target.value === "" ? null : event.target.value,
                })
              }
            >
              <option value="">{props.t("lesson.thinking.default")}</option>
              <option value="off">off</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </label>
          <DictateButton
            t={props.t}
            onText={(text) =>
              props.setDraft(
                props.draft === "" ? text : props.draft + " " + text,
              )
            }
          />
        </div>
      </form>
    </>
  );
}

readTokenFromUrl();
markBuild();
// Any uncaught error must be readable from the outside (smoke reads stderr).
window.addEventListener("error", (event) =>
  console.error(
    "window error",
    event.error instanceof Error ? event.error.stack : event.message,
  ),
);
const root = document.getElementById("root");
if (root === null) throw new Error("missing #root container");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

watchForNewBuild();

/** Provider screen: base, model, key. The key reads back as presence only —
 * the server never sends it out, so the field stays empty by design. */
/** Plugins list with git install. What a plugin asks for is shown before it
 * runs — the learner trusts with open eyes, and removal is one honest click. */
/** Custom themes: a JSON file in, a name in the selector out. The server has
 * already refused anything that is not a design token; the screen only names. */
function ThemesSection(props: {
  t: (key: string) => string;
  presets: ThemePreset[];
  setPresets: (presets: ThemePreset[]) => void;
}): React.ReactElement {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const save = (next: ThemePreset[]): void => {
    setBusy(true);
    api
      .saveThemes(next)
      .then((r) => {
        props.setPresets(r.presets);
        setNote(props.t("themes.saved"));
      })
      .catch((error: unknown) => setNote(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="plugins-section">
      <h3>{props.t("themes.title")}</h3>
      <ul className="plugin-list">
        {props.presets.map((preset) => (
          <li key={preset.name}>
            <span className="plugin-name">{preset.name}</span>
            <span className="plugin-meta">
              {Object.keys(preset.tokens).length}
            </span>
            <button
              className="btn-ghost"
              disabled={busy}
              onClick={() =>
                save(props.presets.filter((p) => p.name !== preset.name))
              }
            >
              {props.t("themes.remove")}
            </button>
          </li>
        ))}
        {props.presets.length === 0 && (
          <li className="state">{props.t("themes.empty")}</li>
        )}
      </ul>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        className="visually-hidden"
        aria-label={props.t("themes.import")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file === undefined) return;
          void file
            .text()
            .then((text) => {
              let raw: unknown;
              try {
                raw = JSON.parse(text) as unknown;
              } catch {
                // A parser's native English sentence in a Russian screen teaches
                // nothing: the file simply is not a theme preset.
                setNote(props.t("themes.bad"));
                return;
              }
              const candidates: unknown[] = Array.isArray(raw)
                ? raw
                : typeof raw === "object" && raw !== null && "presets" in raw
                  ? (((raw as { presets?: unknown }).presets ??
                      []) as unknown[])
                  : [raw];
              const merged = [...props.presets];
              for (const item of candidates) {
                const preset = item as Partial<ThemePreset> | null;
                if (
                  typeof preset?.name !== "string" ||
                  typeof preset.tokens !== "object" ||
                  preset.tokens === null
                )
                  throw new Error(props.t("themes.bad"));
                const value: ThemePreset = {
                  name: preset.name,
                  tokens: preset.tokens,
                };
                const at = merged.findIndex((p) => p.name === value.name);
                if (at === -1) merged.push(value);
                else merged[at] = value;
              }
              save(merged);
            })
            .catch((error: unknown) => setNote(failureText(error, props.t)));
        }}
      />
      <div className="deck-create">
        <button
          className="btn-ghost"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {props.t("themes.import")}
        </button>
        {props.presets.length > 0 && (
          <button
            className="btn-ghost"
            disabled={busy}
            onClick={() => {
              const blob = new Blob(
                [JSON.stringify({ presets: props.presets }, null, 2)],
                {
                  type: "application/json",
                },
              );
              const href = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = href;
              link.download = "learntogether-themes.json";
              document.body.append(link);
              link.click();
              link.remove();
              URL.revokeObjectURL(href);
            }}
          >
            {props.t("themes.export")}
          </button>
        )}
      </div>
      {note !== "" && <p className="plugin-note">{note}</p>}
    </div>
  );
}

/** What the server does without the screen asking: background turns, with
 * their honest state — waiting, running, done, or the named reason they failed. */
function JobsSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [extractOn, setExtractOn] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .graphExtract()
      .then((r) => setExtractOn(r.enabled))
      .catch(() => setExtractOn(true));
  }, []);
  const load = (): void => {
    api
      .jobs()
      .then((r) => setJobs(r.jobs))
      .catch(() => setJobs([]));
  };
  useEffect(load, []);
  return (
    <div className="plugins-section">
      <h3>{props.t("jobs.title")}</h3>
      <label className="switch-line">
        <span>{props.t("jobs.extract")}</span>
        <input
          type="checkbox"
          checked={extractOn ?? true}
          onChange={(event) => {
            const next = event.target.checked;
            setExtractOn(next);
            api.setGraphExtract(next).catch(() => undefined);
          }}
        />
      </label>
      <p className="section-note">{props.t("jobs.extract.hint")}</p>
      {jobs === null ? (
        <p className="state">{props.t("settings.loading")}</p>
      ) : jobs.length === 0 ? (
        <p className="state">{props.t("jobs.empty")}</p>
      ) : (
        <ul className="plugin-list">
          {jobs.map((job) => (
            <li key={job.id}>
              <span className="plugin-name">{job.instruction}</span>
              <span className="plugin-meta">
                {props.t(`jobs.${job.status}`)}
                {job.detail !== "" && ` — ${job.detail}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="deck-create">
        <button className="btn-ghost" onClick={load}>
          {props.t("reviews.refresh")}
        </button>
      </div>
    </div>
  );
}

/** Learner's wishes for the scheduler. Stored sanitized, read back sanitized;
 * the screen shows what the schedule actually uses, not what was typed. */
function FsrsSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [fsrs, setFsrs] = useState<FsrsSettings | null>(null);
  const [stepsText, setStepsText] = useState("");
  const [reStepsText, setReStepsText] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    api
      .fsrs()
      .then((r) => {
        setFsrs(r.fsrs);
        setStepsText(r.fsrs.learningStepsMin.join(", "));
        setReStepsText(r.fsrs.relearningStepsMin.join(", "));
      })
      .catch(() => setNote("offline"));
  }, []);
  if (fsrs === null) {
    return (
      <div className="plugins-section">
        <h3>{props.t("fsrs.title")}</h3>
        <p className="state">
          {note === "offline"
            ? props.t("state.offline")
            : props.t("settings.loading")}
        </p>
      </div>
    );
  }
  const parseSteps = (text: string): number[] =>
    text
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 3600)
      .map((n) => Math.round(n))
      .slice(0, 6);
  const save = (): void => {
    api
      .setFsrs({
        desiredRetention: fsrs.desiredRetention,
        learningStepsMin: parseSteps(stepsText),
        relearningStepsMin: parseSteps(reStepsText),
        dayStartHour: fsrs.dayStartHour,
      })
      .then((r) => {
        setFsrs(r.fsrs);
        setStepsText(r.fsrs.learningStepsMin.join(", "));
        setReStepsText(r.fsrs.relearningStepsMin.join(", "));
        setNote("saved");
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : String(error)),
      );
  };
  const percent = Math.round(fsrs.desiredRetention * 100);
  return (
    <div className="plugins-section">
      <h3>{props.t("fsrs.title")}</h3>
      <label>
        {props.t("fsrs.retention")} ({percent}%)
        <input
          type="range"
          min={70}
          max={97}
          value={percent}
          onChange={(event) =>
            setFsrs({
              ...fsrs,
              desiredRetention: Number(event.target.value) / 100,
            })
          }
        />
      </label>
      <label>
        {props.t("fsrs.steps")}
        <input
          value={stepsText}
          onChange={(event) => setStepsText(event.target.value)}
          placeholder="1, 10"
        />
      </label>
      <label>
        {props.t("fsrs.relearning.steps")}
        <input
          value={reStepsText}
          onChange={(event) => setReStepsText(event.target.value)}
          placeholder="10"
        />
      </label>
      <label>
        {props.t("fsrs.daystart")}
        <input
          type="number"
          min={0}
          max={23}
          value={fsrs.dayStartHour}
          onChange={(event) =>
            setFsrs({
              ...fsrs,
              dayStartHour: Math.min(
                23,
                Math.max(0, Math.round(Number(event.target.value) || 0)),
              ),
            })
          }
        />
      </label>
      <div className="deck-create">
        <button className="btn-primary" onClick={save}>
          {props.t("fsrs.save")}
        </button>
      </div>
      <p className="state" aria-live="polite">
        {note === "saved"
          ? props.t("fsrs.saved")
          : note !== "" && note !== "offline"
            ? note
            : props.t("fsrs.hint")}
      </p>
    </div>
  );
}

/** Where every byte that leaves the machine comes from and where it goes.
 * The screen exists because "we respect your privacy" is not a contract;
 * a list of concrete exits is. Keep it true when the transports change. */
function PrivacySection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  return (
    <div className="plugins-section">
      <h3>{props.t("privacy.title")}</h3>
      <ul className="privacy-list">
        <li>{props.t("privacy.out.context")}</li>
        <li>{props.t("privacy.out.material")}</li>
        <li>{props.t("privacy.out.sidechat")}</li>
        <li>{props.t("privacy.out.models")}</li>
      </ul>
      <ul className="privacy-list">
        <li>{props.t("privacy.stays.key")}</li>
        <li>{props.t("privacy.stays.db")}</li>
        <li>{props.t("privacy.stays.thinking")}</li>
      </ul>
    </div>
  );
}

/** The learner owns the file both ways. Import is a two-step act: the file is
 * read and counted first (`?dry=1` writes nothing), the person sees what would
 * be added, and only then does it land. An instant import makes a downloaded
 * JSON as powerful as a deliberate act. */
function DataSection(props: {
  t: (key: string, vars?: Record<string, string>) => string;
}): React.ReactElement {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{
    name: string;
    dump: unknown;
    report: ImportTable[];
  } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  /** Which build answered. A copy of the base and a file «from another machine»
   * only mean something against a named version — and a missing answer is said,
   * not hidden. */
  const [about, setAbout] = useState<string | null>(null);
  useEffect(() => {
    api
      .health()
      .then((health) =>
        setAbout(
          props.t("data.about", {
            version: health.version,
            schema: String(health.schema),
          }),
        ),
      )
      .catch((error: unknown) => setAbout(failureText(error, props.t)));
  }, [props]);

  const read = (file: File): void => {
    setBusy(true);
    setNote("");
    setPending(null);
    void file
      .text()
      .then((text) => {
        let dump: unknown;
        try {
          dump = JSON.parse(text);
        } catch {
          setNote(props.t("data.import.bad"));
          return null;
        }
        return api
          .importPreview(dump)
          .then((r) => setPending({ name: file.name, dump, report: r.report }));
      })
      .catch((error: unknown) => setNote(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  const apply = (): void => {
    if (pending === null) return;
    setBusy(true);
    api
      .importDump(pending.dump)
      .then((r) => {
        const sum = (pick: (row: ImportTable) => number): number =>
          r.report.reduce((acc, row) => acc + pick(row), 0);
        const counts = `${props.t("data.import.result")}: ${sum((row) => row.inserted)} · ${sum((row) => row.skipped)}`;
        // The copy is named where it was written: «undo» for an import means
        // restoring that file, and a path nobody can read is no undo at all.
        setNote(
          r.backup === null
            ? counts
            : `${counts} · ${props.t("data.import.backup", { path: r.backup })}`,
        );
        setPending(null);
      })
      .catch((error: unknown) => setNote(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  const added =
    pending === null ? [] : pending.report.filter((row) => row.inserted > 0);
  return (
    <div className="plugins-section">
      <h3>{props.t("data.title")}</h3>
      {about !== null && <p className="section-note">{about}</p>}
      <div className="deck-create">
        <button
          className="btn-ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setNote("");
            api
              .downloadExport()
              .catch((error: unknown) => setNote(failureText(error, props.t)))
              .finally(() => setBusy(false));
          }}
        >
          {props.t("data.export")}
        </button>
        <button
          className="btn-ghost"
          disabled={busy}
          onClick={() => importRef.current?.click()}
        >
          {props.t("data.import")}
        </button>
        <input
          ref={importRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file !== undefined) read(file);
          }}
        />
      </div>

      {pending !== null && (
        <div className="import-preview">
          <p className="section-note">
            {props.t("data.preview.title", { name: pending.name })}
          </p>
          {added.length === 0 ? (
            <p className="state">{props.t("data.preview.nothing")}</p>
          ) : (
            <ul className="import-rows">
              {added.map((row) => (
                <li key={row.table}>
                  <span className="import-table">{row.table}</span>
                  <span className="import-count">+{row.inserted}</span>
                  <span className="import-skipped">
                    {props.t("data.preview.skipped", {
                      count: String(row.skipped),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="modal-actions">
            <button
              className="btn-ghost"
              disabled={busy}
              onClick={() => setPending(null)}
            >
              {props.t("data.preview.cancel")}
            </button>
            <button
              className="btn-primary"
              disabled={busy || added.length === 0}
              onClick={apply}
            >
              {props.t("data.preview.apply")}
            </button>
          </div>
        </div>
      )}

      {note !== "" && (
        <p className="modal-status" role="status" aria-live="polite">
          {note}
        </p>
      )}
    </div>
  );
}

function PluginsSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [plugins, setPlugins] = useState<PluginView[] | null>(null);
  const [dir, setDir] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const load = (): void => {
    api
      .plugins()
      .then((r) => {
        setPlugins(r.plugins);
        setDir(r.dir ?? "");
      })
      .catch(() => setPlugins([]));
  };
  useEffect(load, []);
  const install = (): void => {
    if (url.trim() === "" || busy) return;
    setBusy(true);
    setNote("");
    api
      .installPlugin(url.trim())
      .then((r) => {
        setNote(
          `${props.t("plugins.installed")}: ${r.plugin.name}@${r.plugin.commit?.slice(0, 8) ?? "?"}`,
        );
        setUrl("");
        load();
      })
      .catch((error: unknown) => setNote(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="plugins-section">
      <h3>{props.t("plugins.title")}</h3>
      <p className="plugin-note plugin-trust">{props.t("plugins.trust")}</p>
      {plugins === null ? (
        <p className="state">{props.t("settings.loading")}</p>
      ) : (
        <ul className="plugin-list">
          {plugins.map((plugin) => (
            <li key={plugin.name}>
              <span className="plugin-name">
                {plugin.description.ru || plugin.name}
              </span>
              <span className="plugin-meta">
                {plugin.name} · {plugin.version} ·{" "}
                {plugin.commit?.slice(0, 8) ?? props.t("plugins.local")}
              </span>
              <span className="plugin-meta">{plugin.requires.join(", ")}</span>
              <button
                className="btn-ghost"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  api
                    .removePlugin(plugin.name)
                    .then(() => {
                      load();
                      setBusy(false);
                    })
                    .catch(() => setBusy(false));
                }}
              >
                {props.t("plugins.remove")}
              </button>
            </li>
          ))}
          {plugins.length === 0 && (
            <li className="state">{props.t("plugins.empty")}</li>
          )}
        </ul>
      )}
      <div className="deck-create">
        <input
          value={url}
          placeholder={props.t("plugins.url")}
          aria-label={props.t("plugins.url")}
          onChange={(event) => setUrl(event.target.value)}
        />
        <button
          className="btn-primary"
          disabled={busy || url.trim() === ""}
          onClick={install}
        >
          {props.t("plugins.install")}
        </button>
      </div>
      {dir !== "" && (
        <p className="state">
          {props.t("plugins.folder")}: <code>{dir}</code>
        </p>
      )}
      {note !== "" && <p className="plugin-note">{note}</p>}
    </div>
  );
}

/** The keyboard is discoverable or it does not exist: one overlay, every
 * combination the app answers to. */
function ShortcutsOverlay(props: {
  t: (key: string) => string;
  onClose: () => void;
}): React.ReactElement {
  const modal = useRef<HTMLDivElement>(null);
  useFocusReturn(modal);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") props.onClose();
      if (event.key !== "Tab" || modal.current === null) return;
      // aria-modal promises the keyboard stays inside; without a trap that
      // promise is a lie to the one person using only the keyboard.
      const focusable = modal.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === modal.current)
      ) {
        event.preventDefault();
        last.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  const rows: [string, string][] = [
    ["Ctrl / Cmd + Enter", props.t("keys.send")],
    ["Ctrl / Cmd + K", props.t("keys.palette")],
    ["/", props.t("keys.search")],
    ["Enter", props.t("keys.enter")],
    ["↑ ↓", props.t("keys.sheet")],
    ["j k", props.t("keys.feed")],
    ["?", props.t("keys.help")],
    ["n", props.t("keys.new")],
    ["Esc", props.t("keys.close")],
  ];
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.t("keys.title")}
      onClick={props.onClose}
    >
      <div
        ref={modal}
        className="modal"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <h2>{props.t("keys.title")}</h2>
        <table className="deck-table">
          <tbody>
            {rows.map(([keys, what]) => (
              <tr key={keys}>
                <th scope="row">{keys}</th>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="modal-actions">
          <button className="btn-ghost" onClick={props.onClose}>
            {props.t("keys.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Settings: a full-screen modal with side navigation, one pane per subject.
 * The panes are the same components the flat list used; the nav exists so the
 * screen can grow without becoming a scroll of everything. */
/** Speech-to-text endpoint (local whisper.cpp or an explicit cloud). Same
 * rules as the model provider: the key is written but never read back. */
function DictationSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [base, setBase] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState("");
  useEffect(() => {
    api
      .dictation()
      .then((r) => {
        setStatus(r.dictation === null ? null : r.dictation.base);
        setBase(r.dictation?.base ?? "");
        setModel(r.dictation?.model ?? "");
      })
      .catch(() => setStatus(null));
  }, []);
  const save = (): void => {
    api
      .setDictation(base.trim(), model.trim(), apiKey.trim())
      .then((r) => {
        setNote(
          props.t(
            r.dictation === null ? "dictation.removed" : "dictation.saved",
          ),
        );
        setStatus(r.dictation?.base ?? null);
        setApiKey("");
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : String(error)),
      );
  };
  return (
    <div className="plugins-section">
      <h3>{props.t("dictation.title")}</h3>
      <label>
        {props.t("dictation.base")}
        <input
          value={base}
          onChange={(event) => setBase(event.target.value)}
          placeholder="http://127.0.0.1:8080/v1"
        />
      </label>
      <label>
        {props.t("dictation.model")}
        <input
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder="whisper-1"
        />
      </label>
      <label>
        {props.t("settings.key")}
        <input
          type="password"
          value={apiKey}
          placeholder={
            status === null || status === undefined
              ? props.t("settings.key.unset")
              : props.t("settings.key.set")
          }
          onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <div className="deck-create">
        <button className="btn-ghost" disabled={status === null} onClick={save}>
          {props.t("fsrs.save")}
        </button>
      </div>
      {note !== "" && (
        <p className="plugin-note" aria-live="polite">
          {note}
        </p>
      )}
    </div>
  );
}

/** Updates arrive only when the button is pressed, from a feed the person
 * typed themselves. No vendor phone-home, no silent install: the check asks
 * one URL and compares one number, and says which of the two it found. */
/** Which interface this window actually runs. A tab keeps the code it booted
 * with, so two windows can show two different screens; this line settles it. */
function BuildSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const build = runningBuild();
  return (
    <div className="plugins-section">
      <h3>{props.t("build.title")}</h3>
      <p className="state">
        {props.t("build.hint")}{" "}
        <code className="meta-note">
          {build === "" ? props.t("build.dev") : build}
        </code>
      </p>
    </div>
  );
}

function UpdatesSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [url, setUrl] = useState(localStorage.getItem("lth.updateFeed") ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="plugins-section">
      <h3>{props.t("updates.title")}</h3>
      <label>
        {props.t("updates.feed")}
        <input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://example.org/learntogether/latest.json"
        />
      </label>
      <div className="deck-create">
        <button
          className="btn-ghost"
          disabled={busy || url.trim() === ""}
          onClick={() => {
            setBusy(true);
            localStorage.setItem("lth.updateFeed", url.trim());
            api
              .updatesCheck(url.trim())
              .then((r) =>
                setNote(
                  r.updateAvailable
                    ? `${props.t("updates.found")} ${r.current} → ${r.available}`.replace(
                        "→",
                        "→",
                      )
                    : `${props.t("updates.current")} ${r.current}`,
                ),
              )
              .catch((error: unknown) =>
                setNote(error instanceof Error ? error.message : String(error)),
              )
              .finally(() => setBusy(false));
          }}
        >
          {props.t("updates.check")}
        </button>
      </div>
      {note !== "" && (
        <p className="plugin-note" aria-live="polite">
          {note}
        </p>
      )}
      <p className="state">{props.t("updates.hint")}</p>
    </div>
  );
}

const SETTINGS_PANES = [
  "providers",
  "prompts",
  "appearance",
  "dictation",
  "repetitions",
  "plugins",
  "jobs",
  "privacy",
  "outbound",
  "data",
] as const;
type SettingsPane = (typeof SETTINGS_PANES)[number];

function SettingsPanel(props: {
  t: (key: string) => string;
  lang: Lang;
  setLang: (lang: Lang) => void;
  presets: ThemePreset[];
  setPresets: (presets: ThemePreset[]) => void;
  theme: string;
  setTheme: (theme: string) => void;
  appearance: Appearance;
  setAppearance: (appearance: Appearance) => void;
  look: string;
  setLook: (look: string) => void;
}): React.ReactElement {
  const [pane, setPane] = useState<SettingsPane>("providers");
  return (
    <div className="settings-body">
      <nav className="settings-nav" aria-label={props.t("settings.title")}>
        {SETTINGS_PANES.map((item) => (
          <button
            key={item}
            className={pane === item ? "settings-tab active" : "settings-tab"}
            aria-current={pane === item ? "page" : undefined}
            onClick={() => setPane(item)}
          >
            {props.t(`settings.tab.${item}`)}
          </button>
        ))}
      </nav>
      <div className="settings-pane">
        {pane === "providers" && <ProvidersSection t={props.t} />}
        {pane === "outbound" && <OutboundSection t={props.t} />}
        {pane === "appearance" && (
          <>
            <LanguageSection
              t={props.t}
              lang={props.lang}
              setLang={props.setLang}
            />
            {VISUAL_LOCK ? null : (
              <LookSection
                t={props.t}
                look={props.look}
                setLook={props.setLook}
              />
            )}
            <AppearanceSection
              t={props.t}
              theme={props.theme}
              setTheme={props.setTheme}
              presets={props.presets}
              appearance={props.appearance}
              setAppearance={props.setAppearance}
            />
            {VISUAL_LOCK ? null : (
              <ThemesSection
                t={props.t}
                presets={props.presets}
                setPresets={props.setPresets}
              />
            )}
          </>
        )}
        {pane === "prompts" && <PromptsSection t={props.t} />}
        {pane === "dictation" && <DictationSection t={props.t} />}
        {pane === "repetitions" && <FsrsSection t={props.t} />}
        {pane === "plugins" && <PluginsSection t={props.t} />}
        {pane === "jobs" && <JobsSection t={props.t} />}
        {pane === "privacy" && <PrivacySection t={props.t} />}
        {pane === "data" && (
          <>
            <DataSection t={props.t} />
            <UpdatesSection t={props.t} />
            <BuildSection t={props.t} />
          </>
        )}
      </div>
    </div>
  );
}

/** Prompt roles: whose words are in front of the model, and whether the
 * default or a stored override is what speaks. Editing here changes future
 * turns only; the transcript stays as it was said. */
function PromptsSection(props: {
  t: (key: string) => string;
}): React.ReactElement {
  const [rows, setRows] = useState<PromptView[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const load = (): void => {
    api
      .prompts()
      .then((r) => {
        setRows(r.prompts);
        setDrafts(Object.fromEntries(r.prompts.map((p) => [p.role, p.text])));
      })
      .catch(() => setRows([]));
  };
  useEffect(load, []);
  if (rows === null)
    return <p className="state">{props.t("settings.loading")}</p>;
  return (
    <div className="plugins-section">
      <h3>{props.t("prompts.title")}</h3>
      <p className="state">{props.t("prompts.hint")}</p>
      {rows.map((row) => (
        <div key={row.role} className="prompt-row">
          <div className="prompt-head">
            {/* the role names the field, so it is the field's label, not decoration above it */}
            <label className="prompt-role" htmlFor={`prompt-${row.role}`}>
              {props.t(`prompt.role.${row.role}`)}
            </label>
            <span className="plugin-meta">
              {row.isOverride
                ? props.t("prompts.inuse.override")
                : props.t("prompts.inuse.default")}
            </span>
          </div>
          <textarea
            id={`prompt-${row.role}`}
            rows={3}
            value={drafts[row.role] ?? ""}
            maxLength={row.max}
            onChange={(event) =>
              setDrafts({ ...drafts, [row.role]: event.target.value })
            }
          />
          <details className="prompt-default">
            <summary>{props.t("prompts.view.default")}</summary>
            <p>{row.default}</p>
          </details>
          <div className="deck-create">
            <button
              className="btn-primary"
              onClick={() => {
                api
                  .setPrompt(row.role, drafts[row.role] ?? "")
                  .then(() => {
                    load();
                    setNote(props.t("prompts.saved"));
                  })
                  .catch((error: unknown) =>
                    setNote(
                      error instanceof Error ? error.message : String(error),
                    ),
                  );
              }}
            >
              {props.t("prompts.save")}
            </button>
            {(drafts[row.role] ?? "").trim() !== "" && (
              <button
                className="btn-ghost"
                onClick={() => {
                  // «Clear» means the override is gone from the server, not just
                  // from the field: leaving an override behind while the box looks
                  // empty is how «по умолчанию» becomes a lie on screen.
                  setDrafts({ ...drafts, [row.role]: "" });
                  api
                    .setPrompt(row.role, "")
                    .then(() => {
                      load();
                      setNote(props.t("prompts.cleared"));
                    })
                    .catch((error: unknown) =>
                      setNote(
                        error instanceof Error ? error.message : String(error),
                      ),
                    );
                }}
              >
                {props.t("prompts.clear")}
              </button>
            )}
          </div>
        </div>
      ))}
      {note !== "" && (
        <p className="plugin-note" aria-live="polite">
          {note}
        </p>
      )}
    </div>
  );
}

const BUILT_IN_THEMES: readonly { key: string; mode: string }[] = [
  // Sheets are paper over a dark map — the sheet is what a person reads, so the
  // swatch speaks paper.
  { key: "coal-paper", mode: "LIGHT" },
  { key: "dark-ink", mode: "DARK" },
  { key: "light-paper", mode: "LIGHT" },
  { key: "high-contrast", mode: "CONTRAST" },
  { key: "sepia", mode: "LIGHT" },
];

/** The look, on top of the theme: live cards (their swatches read the real
 * tokens, not painted lies), interface zoom, and per-token color overrides.
 * Overrides apply immediately and live only on this machine. */
function AppearanceSection(props: {
  t: (key: string) => string;
  theme: string;
  setTheme: (theme: string) => void;
  presets: ThemePreset[];
  appearance: Appearance;
  setAppearance: (appearance: Appearance) => void;
}): React.ReactElement {
  const [token, setToken] = useState<string>(OVERRIDE_TOKENS[0] ?? "--bg");
  const [color, setColor] = useState("#7aa2ff");
  const a = props.appearance;
  return (
    <div className="plugins-section">
      <h3>{props.t("appearance.themes")}</h3>
      {VISUAL_LOCK ? (
        <p className="state">{props.t("appearance.locked")}</p>
      ) : null}
      {VISUAL_LOCK ? null : (
        <div
          className="theme-grid"
          role="group"
          aria-label={props.t("appearance.themes")}
        >
          {BUILT_IN_THEMES.map((item) => (
            <button
              key={item.key}
              className={
                props.theme === item.key ? "theme-card active" : "theme-card"
              }
              data-theme={item.key}
              aria-pressed={props.theme === item.key}
              onClick={() => props.setTheme(item.key)}
            >
              <span className="theme-preview">
                <span className="tp-page">Aa</span>
                <i className="tp-dot tp-accent" />
                <i className="tp-dot tp-ok" />
                <i className="tp-dot tp-bad" />
              </span>
              <span className="theme-name">{item.key}</span>
              <span className="theme-mode">{item.mode}</span>
            </button>
          ))}
          {props.presets.map((preset) => (
            <button
              key={preset.name}
              className={
                props.theme === `custom:${preset.name}`
                  ? "theme-card active"
                  : "theme-card"
              }
              data-theme={`custom:${preset.name}`}
              aria-pressed={props.theme === `custom:${preset.name}`}
              onClick={() => props.setTheme(`custom:${preset.name}`)}
            >
              <span className="theme-preview">
                <span className="tp-page">Aa</span>
                <i className="tp-dot tp-accent" />
                <i className="tp-dot tp-ok" />
                <i className="tp-dot tp-bad" />
              </span>
              <span className="theme-name">{preset.name}</span>
              <span className="theme-mode">CUSTOM</span>
            </button>
          ))}
        </div>
      )}
      <label className="appearance-row">
        {props.t("appearance.scale")} ({a.scale}%)
        <input
          type="range"
          min={SCALE_RANGE.min}
          max={SCALE_RANGE.max}
          step={5}
          value={a.scale}
          onChange={(event) =>
            props.setAppearance({ ...a, scale: Number(event.target.value) })
          }
        />
      </label>
      <label className="appearance-row">
        {props.t("appearance.text")} ({a.text}%)
        <input
          type="range"
          min={TEXT_RANGE.min}
          max={TEXT_RANGE.max}
          step={5}
          value={a.text}
          onChange={(event) =>
            props.setAppearance({ ...a, text: Number(event.target.value) })
          }
        />
      </label>
      {VISUAL_LOCK ? null : <h3>{props.t("appearance.overrides")}</h3>}
      {VISUAL_LOCK ? null : (
        <>
          <div className="appearance-row override-row">
            <select
              className="tool-select"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              aria-label={props.t("appearance.override.token")}
            >
              {OVERRIDE_TOKENS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <input
              type="color"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              aria-label={props.t("appearance.override.color")}
            />
            <button
              className="btn-ghost"
              onClick={() =>
                props.setAppearance({
                  ...a,
                  overrides: { ...a.overrides, [token]: color },
                })
              }
            >
              {props.t("appearance.override.add")}
            </button>
            {Object.keys(a.overrides).length > 0 && (
              <button
                className="btn-ghost"
                onClick={() => props.setAppearance({ ...a, overrides: {} })}
              >
                {props.t("appearance.override.reset")}
              </button>
            )}
          </div>
          {Object.keys(a.overrides).length > 0 && (
            <ul className="override-list">
              {Object.entries(a.overrides).map(([name, value]) => (
                <li key={name}>
                  <i className="tp-dot" style={{ background: value }} />
                  <span className="plugin-name">{name}</span>
                  <span className="plugin-meta">{value}</span>
                  <button
                    className="btn-ghost"
                    aria-label={`${props.t("appearance.override.remove")} ${name}`}
                    onClick={() => {
                      const next = { ...a.overrides };
                      delete next[name];
                      props.setAppearance({ ...a, overrides: next });
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="state">{props.t("appearance.hint")}</p>
    </div>
  );
}

/** A tab does not notice a rebuild. index.html arrives with `no-store` and the
 * asset names carry hashes, so a *fresh* page always gets the current UI — but
 * a page that was already open keeps running whatever it booted with, and two
 * browsers on one desk then show two different interfaces (the complaint of
 * 2026-12-25: «кнопки не прожимаются» was a window still running yesterday's
 * answer bar). The app asks which files the server would hand out right now
 * and says so in one line instead of letting the person compare screenshots. */
const TICK = 20_000;

/** The JS entry this document runs, or "" in dev (vite serves bare sources). */
function loadedBundle(): string {
  const src =
    document.querySelector<HTMLScriptElement>('script[type="module"][src]')
      ?.src ?? "";
  const file = src.split("/").pop() ?? "";
  return file.includes("index-") ? file : "";
}

/** The build a tab is running, spelled out where a person can read it. Two
 * windows on one desk showed two different interfaces, and the only cure is
 * the one nobody guesses: reload. Settings names the build this window has. */
export function runningBuild(): string {
  return loadedBundle();
}

/** Marks the document so a screenshot carries its own build, and tells the
 * console the same thing: «why does my screen differ» stops being a guess. */
export function markBuild(): void {
  const mine = loadedBundle();
  if (mine === "") return;
  document.documentElement.dataset.build = mine
    .replace(/^index-/, "")
    .replace(/\.js$/, "");
  console.info(`[lth] interface build ${mine}`);
}

/** Files with a hash in their name. The set, not just the entry script: a
 * rebuild that touched only CSS left the entry name untouched, and the stale
 * window stayed silent behind a changed stylesheet (2026-12-25). */
const hashed = (raw: string): string => {
  const found = new Set<string>();
  for (const match of raw.matchAll(
    /(?:src|href)="[^"]*?(assets\/[^"?#]+\.(?:js|css))"/g,
  )) {
    found.add(match[1] as string);
  }
  return [...found].sort().join(",");
};

/** What this document actually loaded: the same set, read off the live DOM. */
function loadedFiles(): string {
  const urls = [...document.querySelectorAll<HTMLElement>("[src], [href]")]
    .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? "")
    .filter((value) => /assets\/[^"?#]+\.(js|css)$/.test(value));
  return hashed(urls.map((value) => `href="${value}"`).join(" "));
}

/** What this window looks like from the inside, spelled in ASCII so it
 * survives a query string unreadably: «why is my screen not the build you
 * shipped» is answered by one line of the server log instead of another
 * round of screenshots (2026-12-25: a window showed an answer bar with no
 * answer button, and no measurement of it could be taken from the outside).
 */
export type Report = {
  win: string;
  doc: string;
  top: string;
  sheet: string;
  send: string;
  /** варианты вопроса: число + «b» (кнопки) или «p» (обычный текст) */
  opts: string;
  /** what actually catches a pointer at the first option's center */
  hit: string;
  /** pointerdown/click seen on an option since this window booted */
  clk: string;
  look: string;
};

/** The poll URL. Without a report it is exactly what older tabs already send,
 * which is the point: a line in the log with no `v=` is a tab that booted
 * before this build and never reloaded. */
export function checkUrl(now: number, report: Report | null): string {
  const parts = [`check=${now}`];
  if (report !== null) {
    parts.push("v=1", `win=${report.win}`, `doc=${report.doc}`, `top=${report.top}`, `sheet=${report.sheet}`, `send=${report.send}`, `opts=${report.opts}`, `hit=${report.hit}`, `clk=${report.clk}`, `look=${report.look}`);
  }
  return `index.html?${parts.join("&")}`;
}

/** width-x-y of a box, or why there is none. */
function place(el: Element | null): string {
  if (el === null) return "none";
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return "zero";
  return `${Math.round(r.width)}-${Math.round(r.x)}-${Math.round(r.y)}`;
}

/** Open question, spelled as «4b» (four buttons) or «4p» (four plain lines):
 * a card that lost its buttons cannot be answered at all, and that is a
 * different bug from a click that does not land. */
function optionsShape(): string {
  const options = [...document.querySelectorAll(".check-open .options .option")];
  if (options.length === 0) return "none";
  const buttons = options.filter((el) => el.tagName === "BUTTON").length;
  const picked = options.findIndex((el) => el.classList.contains("option-on"));
  return `${options.length}${buttons === 0 ? "p" : "b"}-${picked}`;
}

/** Every pointer press and every click that lands on an answer option, since
 * this window booted. «3-3» with nothing picked means the press arrives and
 * the choice is lost afterwards; «0-0» after a person pressed a variant means
 * the event never reached the page at all. Those two look identical on a
 * screenshot and are fixed in different places (2026-12-25). */
const sees = { pointerdown: 0, click: 0 };
let metered = false;

const onOption = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(".option") !== null;

export function meterClicks(): void {
  if (metered) return;
  metered = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (onOption(event.target)) sees.pointerdown += 1;
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      if (onOption(event.target)) sees.click += 1;
    },
    true,
  );
}

/** Who stands at the center of the first option. «option» means a click can
 * land; anything else is the thing that has been stealing it. */
function optionHit(): string {
  const first = document.querySelector(".check-open .options .option");
  if (first === undefined || first === null) return "no-option";
  const r = first.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return "zero";
  const top = document.elementFromPoint(
    Math.round(r.left + r.width / 2),
    Math.round(r.top + r.height / 2),
  );
  if (top === null || !first.contains(top)) return "stolen";
  return "option";
}

/** Numbers read off the live document — the parts a screenshot cannot say. */
export function readReport(): Report {
  const send = document.querySelector<HTMLButtonElement>(
    ".composer-quick .btn-primary, .thinking-actions .btn-primary, .composer-quick .composer-send",
  );
  const scroll = document.scrollingElement;
  return {
    win: `${window.innerWidth}x${window.innerHeight}`,
    doc: String(document.documentElement.scrollHeight),
    top: String(Math.round(scroll?.scrollTop ?? 0)),
    sheet: place(document.querySelector(".sheet")),
    send:
      send === null
        ? "none"
        : `${place(send)}-${send.disabled === true ? `off-${send.dataset.gate ?? "?"}` : "on"}`,
    opts: optionsShape(),
    hit: optionHit(),
    clk: `${sees.pointerdown}-${sees.click}`,
    look: document.documentElement.dataset.look ?? "base",
  };
}

/** Which files the server would hand to a page reloaded right now. The poll
 * doubles as the heartbeat that reports this window's own geometry. */
async function servedFiles(): Promise<string> {
  let report: Report | null = null;
  try {
    report = readReport();
  } catch {
    report = null;
  }
  const html = await fetch(checkUrl(Date.now(), report), {
    cache: "no-store",
  }).then((r) => (r.ok ? r.text() : ""));
  return hashed(html);
}

/** Returns a stop function. Silence on every failure: an update check that
 * shouts about its own network trouble is worse than no check at all. */
export function watchUpdate(onUpdate: () => void): () => void {
  meterClicks();
  const mine = loadedFiles();
  if (mine === "") return () => {};
  let alive = true;
  const ask = (): void => {
    void servedFiles()
      .then((theirs) => {
        if (alive && theirs !== "" && theirs !== mine) onUpdate();
      })
      .catch(() => {});
  };
  const timer = window.setInterval(ask, TICK);
  const onVisible = (): void => {
    if (document.visibilityState === "visible") ask();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    alive = false;
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

import { useEffect, useMemo, useState } from "react";
import { api, type ChainRow } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { caption } from "./lib/plain.ts";
import { failureText } from "./lib/failure.ts";

/** Chains: the reasoning the graph carries, read as sentences. The table is
 * the map's edge list from the other side — premises leaning on a conclusion,
 * grouped by the lesson that grew them. Selection has a real destination:
 * sending chains to practice pins their conclusions as the practice focus. */
/** страница списка: референс показывает шесть цепочек и просит ещё */
const PAGE = 6;

export function Chains(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  onOpenSession: (id: string) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const [chains, setChains] = useState<ChainRow[] | null>(null);
  const [broken, setBroken] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"new" | "node">("new");
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = (): void => {
    setBroken("");
    api
      .chains()
      .then((r) => setChains(r.chains))
      .catch((error: unknown) => setBroken(failureText(error, props.t)));
  };
  useEffect(load, []);

  const shown = useMemo(() => {
    if (chains === null) return [];
    const needle = query.trim().toLowerCase();
    if (needle === "") return chains;
    return chains.filter(
      (chain) =>
        chain.node.title.toLowerCase().includes(needle) ||
        chain.premises.some((p) => p.title.toLowerCase().includes(needle)),
    );
  }, [chains, query]);

  /* the reference reads this table newest first; «по узлам» расставляет его
     по имени вывода — так узлы с несколькими цепочками стоят рядом */
  const sorted = useMemo(() => {
    const list = [...shown];
    return sort === "new"
      ? list.sort((a, b) => b.created.localeCompare(a.created) || a.node.title.localeCompare(b.node.title))
      : list.sort((a, b) => a.node.title.localeCompare(b.node.title) || b.created.localeCompare(a.created));
  }, [shown, sort]);
  const page = sorted.slice(0, limit);
  const toggleOpen = (id: string): void => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggle = (id: string): void => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toPractice = (): void => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    const titles = [...picked];
    void api
      .createSession(props.t("chains.practice.title", { count: String(titles.length) }), "practice")
      .then(({ id }) => Promise.all(titles.map((nodeId) => api.addPracticeNode(id, nodeId))).then(() => id))
      .then((id) => {
        setPicked(new Set());
        props.onOpenSession(id);
      })
      .catch((error: unknown) => props.onError(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  if (broken !== "") {
    return (
      <p className="state state-error" role="alert">
        <span>{broken}</span>{" "}
        <button className="btn-ghost btn-sm" onClick={load}>
          {props.t("state.retry")}
        </button>
      </p>
    );
  }
  if (chains === null) return <p className="state">{props.t("state.loading")}</p>;
  return (
    <div className="chains">
      {/* утопленная полоса под шапкой листа: поиск и порядок просмотра —
          инструменты списка, им место в ней, а не первым полем над таблицей */}
      <div className="sheet-meta">
        <label className="chains-search">
          <Icon name="search" />
          <input
            type="search"
            aria-label={props.t("chains.search")}
            placeholder={props.t("chains.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(PAGE);
            }}
          />
        </label>
        <span className="grow" />
        <div className="seg" role="group" aria-label={props.t("chains.sort")}>
          <button type="button" aria-pressed={sort === "new"} onClick={() => setSort("new")}>
            {props.t("chains.sort.new")}
          </button>
          <button type="button" aria-pressed={sort === "node"} onClick={() => setSort("node")}>
            {props.t("chains.sort.node")}
          </button>
        </div>
      </div>
      {shown.length === 0 && (
        <div className="empty-plate">
          <p className="empty-title">
            {query.trim() === "" ? props.t("chains.empty.title") : props.t("chains.empty.filter")}
          </p>
          <p className="empty-line">{props.t("chains.empty.line")}</p>
          <div className="empty-actions">
            {query.trim() !== "" && (
              <button className="btn-ghost" onClick={() => setQuery("")}>
                {props.t("chains.empty.clear")}
              </button>
            )}
            <button className="btn-primary" onClick={() => { location.hash = "none"; }}>
              {props.t("chains.empty.go")}
            </button>
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <div className="chains-cols" aria-hidden="true">
          <span className="chains-col-name">{props.t("chains.col.name")}</span>
          <span className="chains-col-props">{props.t("chains.col.props")}</span>
          <span className="chains-col-created">{props.t("chains.col.created")}</span>
        </div>
      )}
      <ul className="chains-list">
        {page.map((chain) => {
          const key = `${chain.session?.id ?? "free"}-${chain.node.id}`;
          const expanded = open.has(key);
          return (
          <li className="chains-row" key={key}>
            <label className="chains-pick" data-hint={props.t("chains.pick.hint")}>
              <input
                type="checkbox"
                checked={picked.has(chain.node.id)}
                onChange={() => toggle(chain.node.id)}
                aria-label={props.t("chains.pick", { title: caption(chain.node.title) })}
              />
            </label>
            <div className="chains-body">
              {/* строка называется выводом, посылки — тихая строка под ним;
                  подробности открываются по клику, а не живут вторым этажом */}
              <button
                type="button"
                className="chains-title-btn"
                aria-expanded={expanded}
                onClick={() => toggleOpen(key)}
              >
                <span className="chains-title" title={chain.node.title}>
                  {caption(chain.node.title)}
                </span>
                <span className="chains-chain">
                  {chain.premises.map((premise, index) => (
                    <span key={premise.id} className="chains-link">
                      {index > 0 && <span className="chains-and">∧</span>}
                      <span className="chains-chip" title={`${premise.title} · ${props.t(`link.${premise.link}.out`)}`}>
                        <span className="chains-rel">{props.t(`link.${premise.link}.out`)}</span>
                        {caption(premise.title)}
                      </span>
                    </span>
                  ))}
                </span>
              </button>
              {expanded && (
                <div className="chains-detail">
                  <span className="chains-steps">
                    {chain.premises.map((premise, index) => (
                      <span key={premise.id} className="chains-link">
                        {index > 0 && <span className="chains-arrow" aria-hidden="true">∧</span>}
                        <span>{caption(premise.title)}</span>
                      </span>
                    ))}
                    <span className="chains-arrow" aria-hidden="true">→</span>
                    <span className="chains-term">{caption(chain.node.title)}</span>
                  </span>
                  {chain.node.summary !== "" && <p className="chains-summary">{chain.node.summary}</p>}
                </div>
              )}
            </div>
            {/* на десктопе обёртка display:contents — колонки сетки те же;
                на 375 мета становится одной flex-строкой: без второго этажа
                и без наложения даты на счётчик */}
            <span className="chains-meta">
              <span className="chains-props" data-cap={props.t("chains.col.props")}>
                {chain.premises.length}
              </span>
              <span className="chains-created" data-cap={props.t("chains.col.created")}>
                {Number(chain.created.slice(8, 10))} {props.t(`chains.month.${chain.created.slice(5, 7)}`)}
              </span>
            </span>
          </li>
          );
        })}
      </ul>
      {/* конец списка говорит числом и даёт следующую страницу, а не строкой
          «это всё»: человек видит, сколько цепочек осталось за экраном */}
      {shown.length > 0 && (
        <div className="sheet-meta chains-shown">
          <span className="meta-note">
            {props.t("chains.shown", { shown: String(page.length), total: String(shown.length) })}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={page.length >= shown.length}
            onClick={() => setLimit((current) => current + PAGE)}
          >
            {props.t("chains.more")}
          </button>
        </div>
      )}
      {picked.size > 0 && (
        <div className="chains-actions">
          <button className="btn-primary" disabled={busy} onClick={toPractice}>
            <Icon name="send" />
            {props.t("chains.practice", { count: String(picked.size) })}
          </button>
        </div>
      )}
    </div>
  );
}

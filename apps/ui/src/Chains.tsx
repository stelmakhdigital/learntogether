import { useEffect, useMemo, useState } from "react";
import { api, type ChainRow } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { failureText } from "./lib/failure.ts";

/** Chains: the reasoning the graph carries, read as sentences. The table is
 * the map's edge list from the other side — premises leaning on a conclusion,
 * grouped by the lesson that grew them. Selection has a real destination:
 * sending chains to practice pins their conclusions as the practice focus. */
export function Chains(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  onOpenSession: (id: string) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const [chains, setChains] = useState<ChainRow[] | null>(null);
  const [broken, setBroken] = useState("");
  const [query, setQuery] = useState("");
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

  /* the reference reads this table newest first: flat, not filed by lesson */
  const sorted = useMemo(
    () => [...shown].sort((a, b) => b.created.localeCompare(a.created)),
    [shown],
  );
  const nodeCount = useMemo(() => new Set(chains?.flatMap((c) => [c.node.id, ...c.premises.map((p) => p.id)]) ?? []).size, [chains]);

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
      <input
        className="chains-search"
        type="search"
        aria-label={props.t("chains.search")}
        placeholder={props.t("chains.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p className="chains-count">
        {props.t("chains.count", { count: String(shown.length), nodes: String(nodeCount) })}
      </p>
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
          <span className="chains-col-created">
            {props.t("chains.col.created")}
            <i className="sort-caret" aria-hidden="true">▾</i>
          </span>
        </div>
      )}
      <ul className="chains-list">
        {sorted.map((chain) => (
          <li className="chains-row" key={`${chain.session?.id ?? "free"}-${chain.node.id}`}>
            <label className="chains-pick" data-hint={props.t("chains.pick.hint")}>
              <input
                type="checkbox"
                checked={picked.has(chain.node.id)}
                onChange={() => toggle(chain.node.id)}
                aria-label={props.t("chains.pick", { title: chain.node.title })}
              />
            </label>
            <div className="chains-body">
              <p className="chains-title" title={chain.node.title}>
                {chain.node.title}
                <span className="chains-arrow" aria-hidden="true">→</span>
              </p>
              <p className="chains-chain">
                {chain.premises.map((premise, index) => (
                  <span key={premise.id} className="chains-link">
                    {index > 0 && <span className="chains-and">∧</span>}
                    <span className="chains-chip" title={`${premise.title} · ${props.t(`link.${premise.link}.out`)}`}>
                      {premise.title}
                    </span>
                  </span>
                ))}
              </p>
              {chain.node.summary !== "" && (
                <details className="chains-expand">
                  <summary aria-label={chain.node.title}>▸</summary>
                  <p className="chains-summary">{chain.node.summary}</p>
                </details>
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
                <span className="chain-year">{chain.created.slice(0, 5)}</span>
                {chain.created.slice(5, 10)}
              </span>
            </span>
          </li>
        ))}
        {/* конец ленты: строка-терминатор честнее 300px ничьего поля */}
        <li className="chains-end" aria-hidden="true">
          {props.t("chains.end")}
        </li>
      </ul>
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

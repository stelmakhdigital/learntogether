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

  const groups = useMemo(() => {
    const bySession = new Map<string, { title: string; rows: ChainRow[] }>();
    for (const chain of shown) {
      const key = chain.session?.id ?? "";
      const group = bySession.get(key) ?? { title: chain.session?.title ?? props.t("chains.free"), rows: [] };
      group.rows.push(chain);
      bySession.set(key, group);
    }
    return [...bySession.entries()];
  }, [shown, props]);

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
      {shown.length === 0 && <p className="state">{props.t("chains.empty")}</p>}
      {groups.map(([sessionId, group]) => (
        <section className="chains-group" key={sessionId}>
          <h3 className="chains-group-title">{group.title}</h3>
          <ul className="chains-list">
            {group.rows.map((chain) => (
              <li className="chains-row" key={chain.node.id}>
                <label className="chains-pick">
                  <input
                    type="checkbox"
                    checked={picked.has(chain.node.id)}
                    onChange={() => toggle(chain.node.id)}
                    aria-label={props.t("chains.pick", { title: chain.node.title })}
                  />
                </label>
                <div className="chains-body">
                  <p className="chains-sentence">
                    {chain.premises.map((premise, index) => (
                      <span key={premise.id} className="chains-chip" title={props.t(`link.${premise.link}.out`)}>
                        {index > 0 && <span className="chains-and">∧</span>}
                        {premise.title}
                      </span>
                    ))}
                    <span className="chains-arrow">⇒</span>
                    <strong>{chain.node.title}</strong>
                  </p>
                  {chain.node.summary !== "" && <p className="chains-summary">{chain.node.summary}</p>}
                </div>
                <span className="chains-meta">
                  {chain.premises.length} · {chain.created.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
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

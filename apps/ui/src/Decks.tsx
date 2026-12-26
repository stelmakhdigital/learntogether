import { useCallback, useEffect, useRef, useState } from "react";
import { api, type DeckSummary, type ReviewStats } from "./api.ts";
import { failureKind, failureText, type FailureState } from "./lib/failure.ts";
import { StateScreen } from "./State.tsx";

/** Deck table: the four numbers a learner decides with — what exists, how much
 * is in it, what is due now, what FSRS has not seen yet. Due and new read the
 * node's memory state, never the card (D-012), so the numbers cannot lie twice. */
export function Decks(props: {
  t: (key: string) => string;
  onReview: (deckId: string, title: string) => void;
}): React.ReactElement {
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [broken, setBroken] = useState<FailureState | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [importNote, setImportNote] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const importDeckId = useRef<string | null>(null);

  const load = useCallback((): void => {
    setBroken(null);
    api
      .decks()
      .then((r) => setDecks(r.decks))
      .catch((error: unknown) => setBroken(failureKind(error)));
  }, []);

  useEffect(load, [load]);

  const create = (): void => {
    if (title.trim() === "" || busy) return;
    setBusy(true);
    setFailed("");
    api
      .createDeck(title.trim())
      .then(() => {
        setTitle("");
        load();
      })
      .catch((error: unknown) => setFailed(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  if (broken !== null) return <StateScreen state={broken} t={props.t} onRetry={load} />;
  if (decks === null) return <StateScreen state="loading" t={props.t} />;

  return (
    <section className="decks" aria-label={props.t("nav.decks")}>
      {/* служебная полоса под шапкой листа — тот же слой, что у планов и цепочек */}
      <div className="sheet-meta">
        <span className="meta-note">{props.t("decks.meta")}</span>
      </div>
      <form
        className="deck-create"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <input
          value={title}
          placeholder={props.t("decks.placeholder")}
          aria-label={props.t("decks.placeholder")}
          onChange={(event) => setTitle(event.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={busy || title.trim() === ""}>
          {props.t("decks.create")}
        </button>
      </form>
      {failed !== "" && <p className="state-error">{failed}</p>}
      {importNote !== "" && <p className="state">{importNote}</p>}
      <input
        ref={fileRef}
        type="file"
        accept=".txt,.md,text/plain"
        className="visually-hidden"
        aria-label={props.t("decks.import")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          const deckId = importDeckId.current;
          if (file === undefined || deckId === null) return;
          setImportNote("");
          void file
            .text()
            .then((text) => api.importCards(deckId, text))
            .then((r) => {
              setImportNote(`${props.t("decks.imported")}: ${r.created}${r.skipped > 0 ? ` · ${props.t("decks.skipped")} ${r.skipped}` : ""}`);
              load();
            })
            .catch((error: unknown) => setFailed(failureText(error, props.t)));
        }}
      />
      {decks.length === 0 ? (
        <p className="state">{props.t("decks.empty")}</p>
      ) : (
        <table className="deck-table">
          <thead>
            <tr>
              <th>{props.t("decks.name")}</th>
              <th>{props.t("decks.cards")}</th>
              <th>{props.t("decks.due")}</th>
              <th>{props.t("decks.new")}</th>
              <th>{props.t("decks.actions")}</th>
              <td aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {decks.map((deck) => (
              <tr key={deck.id}>
                <th scope="row">{deck.title}</th>
                <td>{deck.cards}<span className="deck-col-tag"> {props.t("decks.cards")}</span></td>
                <td>{deck.due}<span className="deck-col-tag"> {props.t("decks.due")}</span></td>
                <td>{deck.news}<span className="deck-col-tag"> {props.t("decks.new")}</span></td>
                <td>
                  <button disabled={deck.due + deck.news === 0} onClick={() => props.onReview(deck.id, deck.title)}>
                    {props.t("decks.review")}
                  </button>
                  <button
                    className="btn-ghost"
                    onClick={() => {
                      importDeckId.current = deck.id;
                      fileRef.current?.click();
                    }}
                  >
                    {props.t("decks.import")}
                  </button>
                  {deck.id !== "deck_default" && (
                    <button
                      className="btn-danger"
                      disabled={busy}
                      onClick={() => {
                        // The box goes, the knowledge stays: the server moves the
                        // cards to the default box — say that before asking.
                        if (!window.confirm(`${props.t("decks.delete.ask")}: ${deck.title}?`)) return;
                        setBusy(true);
                        api
                          .deleteDeck(deck.id)
                          .then(load)
                          .catch((error: unknown) => setFailed(failureText(error, props.t)))
                          .finally(() => setBusy(false));
                      }}
                    >
                      {props.t("decks.delete")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <StatsPanel t={props.t} />
    </section>
  );
}

const STATE_KEYS = ["new", "learning", "review", "relearning"] as const;

/** FSRS speaking with numbers: what the memory holds in each state and where
 * the next eight days of due dates fall. Overdue folds into «today» — the
 * debt belongs to today, and the panel says so with one bar, not a lie. */
function StatsPanel(props: { t: (key: string) => string }): React.ReactElement {
  const [stats, setStats] = useState<ReviewStats | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api
      .reviewStats()
      .then(setStats)
      .catch(() => setFailed(true));
  }, []);
  if (failed) return <p className="state">{props.t("state.offline")}</p>;
  if (stats === null) return <p className="state">{props.t("settings.loading")}</p>;
  const max = Math.max(1, ...stats.forecast.map((d) => d.count));
  return (
    <section className="stats-panel" aria-label={props.t("stats.title")}>
      <h3>{props.t("stats.title")}</h3>
      <ul className="stats-states">
        {STATE_KEYS.map((key) => (
          <li key={key} className={`stat-chip stat-${key}`}>
            <b>{stats.states[key]}</b> {props.t(`stats.state.${key}`)}
          </li>
        ))}
      </ul>
      <div className="stats-forecast" role="img" aria-label={`${props.t("stats.dueToday")}: ${stats.dueToday}`}>
        {stats.forecast.map((day) => (
          <div
            key={day.day}
            className="stats-bar"
            title={`${day.day === 0 ? props.t("stats.dueToday") : `+${day.day}`}: ${day.count}`}
            style={{ height: `${Math.round(8 + 88 * Math.sqrt(day.count / max))}%` }}
          />
        ))}
      </div>
      <p className="state">
        {props.t("stats.dueToday")}: {stats.dueToday}
      </p>
    </section>
  );
}

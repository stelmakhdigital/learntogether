import { useCallback, useEffect, useState } from "react";
import { api, type DeckSummary } from "./api.ts";
import { StateScreen } from "./State.tsx";

/** Deck table: the four numbers a learner decides with — what exists, how much
 * is in it, what is due now, what FSRS has not seen yet. Due and new read the
 * node's memory state, never the card (D-012), so the numbers cannot lie twice. */
export function Decks(props: {
  t: (key: string) => string;
  onReview: (deckId: string, title: string) => void;
}): React.ReactElement {
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [error, setError] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");

  const load = useCallback((): void => {
    setError(false);
    api
      .decks()
      .then((r) => setDecks(r.decks))
      .catch(() => setError(true));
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
      .catch((error: unknown) => setFailed(String(error instanceof Error ? error.message : error)))
      .finally(() => setBusy(false));
  };

  if (error) return <StateScreen state="error" t={props.t} onRetry={load} />;
  if (decks === null) return <StateScreen state="loading" t={props.t} />;

  return (
    <section className="decks" aria-label={props.t("nav.decks")}>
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
        <button type="submit" disabled={busy || title.trim() === ""}>
          {props.t("decks.create")}
        </button>
      </form>
      {failed !== "" && <p className="state-error">{failed}</p>}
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
              <td aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {decks.map((deck) => (
              <tr key={deck.id}>
                <th scope="row">{deck.title}</th>
                <td>{deck.cards}</td>
                <td>{deck.due}</td>
                <td>{deck.news}</td>
                <td>
                  <button disabled={deck.due === 0} onClick={() => props.onReview(deck.id, deck.title)}>
                    {props.t("decks.review")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

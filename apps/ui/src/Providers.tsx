// Endpoints the learner keeps (D-006) and what a call would carry.
//
// Two screens, one rule: a number on screen names its source. A preset is a
// named pair «address + model», its key is written but never read back, and the
// outbound counts arrive from the server measured on the request builder — this
// file adds nothing to them and rounds nothing away.
import { useEffect, useState } from "react";
import { api, type OutboundView, type PresetView, type SessionRow } from "./api.ts";
import { failureKind, failureText, type FailureState } from "./lib/failure.ts";
import { StateScreen } from "./State.tsx";

/** The screen's dictionary call: the root `t` also takes {vars}, and the
 * outbound caption names the lesson it counted. */
type Translator = (key: string, vars?: Record<string, string>) => string;

type Draft = {
  id: string;
  name: string;
  base: string;
  model: string;
  cheap: string;
  priceIn: number;
  priceOut: number;
  /** What is typed here. "" means «keep whatever is stored» — the rule the
   * single-provider screen already followed, kept for the list too. */
  key: string;
};

const emptyDraft = (): Draft => ({ id: "", name: "", base: "", model: "", cheap: "", priceIn: 0, priceOut: 0, key: "" });

const draftOf = (preset: PresetView): Draft => ({
  id: preset.id,
  name: preset.name,
  base: preset.base,
  model: preset.model,
  cheap: preset.cheap,
  priceIn: preset.priceIn,
  priceOut: preset.priceOut,
  key: "",
});

export function ProvidersSection(props: { t: Translator }): React.ReactElement {
  const t = props.t;
  const [list, setList] = useState<{ active: string; presets: PresetView[] } | null>(null);
  const [broken, setBroken] = useState<FailureState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);

  const load = (): void => {
    setBroken(null);
    api
      .providers()
      .then(setList)
      .catch((error: unknown) => setBroken(failureKind(error)));
  };
  useEffect(load, []);

  /** One write path: the whole list, with the untouched presets carried along.
   * Half-lists would silently delete what the screen never showed. A key rides
   * only on the item it belongs to — and only when somebody typed it. */
  const commit = (
    items: { id?: string; name: string; base: string; model: string; cheap: string; priceIn: number; priceOut: number; apiKey?: string | null }[],
    active: string,
  ): void => {
    if (busy || items.length === 0) return;
    setBusy(true);
    setFailed("");
    api
      .saveProviders(active, items)
      .then((saved) => {
        setList(saved);
        setDraft(null);
        setNote(t("settings.saved"));
      })
      .catch((error: unknown) => setFailed(failureText(error, t)))
      .finally(() => setBusy(false));
  };

  const fields = (preset: PresetView): { id: string; name: string; base: string; model: string; cheap: string; priceIn: number; priceOut: number } => ({
    id: preset.id,
    name: preset.name,
    base: preset.base,
    model: preset.model,
    cheap: preset.cheap,
    priceIn: preset.priceIn,
    priceOut: preset.priceOut,
  });

  const saveDraft = (): void => {
    if (draft === null) return;
    const edited = {
      ...(draft.id === "" ? {} : { id: draft.id }),
      name: draft.name.trim() === "" ? draft.model.trim() : draft.name.trim(),
      base: draft.base.trim(),
      model: draft.model.trim(),
      cheap: draft.cheap.trim(),
      priceIn: draft.priceIn,
      priceOut: draft.priceOut,
      ...(draft.key.trim() === "" ? {} : { apiKey: draft.key.trim() }),
    };
    const rest = (list?.presets ?? []).filter((preset) => preset.id !== draft.id).map(fields);
    const next = [...rest, edited];
    const wanted = list?.active ?? "";
    // Losing the active endpoint on a rename would silently move every later
    // call to another address: keep it when it survived, else take the first.
    const active = next.some((preset) => "id" in preset && preset.id === wanted) ? wanted : (next[0]?.id ?? "");
    commit(next, active);
  };

  const remove = (preset: PresetView): void => {
    const rest = (list?.presets ?? []).filter((p) => p.id !== preset.id).map(fields);
    const active = list?.active === preset.id ? (rest[0]?.id ?? "") : list?.active ?? "";
    commit(rest, active);
  };

  const test = (preset: PresetView): void => {
    setFailed("");
    setNote(t("providers.testing"));
    api
      .testPreset(preset.id)
      .then((answer) => setNote(`${t("providers.test.ok")}: ${answer.stop}`))
      .catch((error: unknown) => setFailed(`${t("providers.test.fail")}: ${String(error instanceof Error ? error.message : error)}`));
  };

  if (broken !== null) return <StateScreen state={broken} t={t} onRetry={load} />;
  if (list === null) return <StateScreen state="loading" t={t} />;

  return (
    <section className="providers" aria-label={t("settings.tab.providers")}>
      <p className="section-note">{t("providers.note")}</p>
      {list.presets.length === 0 && draft === null && <p className="state">{t("providers.empty")}</p>}
      {list.presets.length > 0 && (
        <fieldset className="presets">
          <legend className="visually-hidden">{t("providers.active")}</legend>
          {list.presets.map((preset) => (
            <div className="preset" key={preset.id}>
              <label className="preset-pick">
                <input
                  type="radio"
                  name="preset-active"
                  checked={list.active === preset.id}
                  onChange={() => commit(list.presets.map(fields), preset.id)}
                  disabled={busy}
                />
                <span className="preset-name">{preset.name}</span>
              </label>
              <p className="preset-base">{preset.base}</p>
              <p className="preset-models">
                {preset.model}
                {preset.cheap !== "" && ` → ${preset.cheap}`}
              </p>
              <p className="preset-meta">
                <span className={preset.hasKey ? "preset-key set" : "preset-key"}>{t(preset.hasKey ? "providers.key.set" : "providers.key.unset")}</span>
                {(preset.priceIn > 0 || preset.priceOut > 0) && (
                  <span>
                    {t("providers.price.per.million")} {preset.priceIn} / {preset.priceOut}
                  </span>
                )}
              </p>
              <div className="preset-actions">
                <button className="btn-ghost" disabled={busy} onClick={() => test(preset)}>
                  {t("providers.test")}
                </button>
                <button disabled={busy} onClick={() => setDraft(draftOf(preset))}>
                  {t("providers.edit")}
                </button>
                <button className="btn-danger" disabled={busy || list.presets.length < 2} onClick={() => remove(preset)}>
                  {t("providers.remove")}
                </button>
              </div>
            </div>
          ))}
        </fieldset>
      )}

      {draft === null ? (
        <button className="btn-ghost preset-add" disabled={busy} onClick={() => setDraft(emptyDraft())}>
          {t("providers.add")}
        </button>
      ) : (
        <form
          className="preset-form"
          onSubmit={(event) => {
            event.preventDefault();
            saveDraft();
          }}
        >
          <label>
            {t("providers.name")}
            <input value={draft.name} placeholder={draft.model.trim()} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label>
            {t("settings.base")}
            <input value={draft.base} placeholder="http://127.0.0.1:8000/v1" onChange={(event) => setDraft({ ...draft, base: event.target.value })} required />
          </label>
          <label>
            {t("settings.model")}
            <input value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} required />
          </label>
          <label>
            {t("settings.cheap")}
            <input
              value={draft.cheap}
              placeholder={t("settings.cheap.placeholder")}
              onChange={(event) => setDraft({ ...draft, cheap: event.target.value })}
            />
          </label>
          <label>
            {t("settings.price.in")}
            <input
              type="number"
              min={0}
              step="0.01"
              value={draft.priceIn}
              onChange={(event) => setDraft({ ...draft, priceIn: Math.max(0, Number(event.target.value) || 0) })}
            />
          </label>
          <label>
            {t("settings.price.out")}
            <input
              type="number"
              min={0}
              step="0.01"
              value={draft.priceOut}
              onChange={(event) => setDraft({ ...draft, priceOut: Math.max(0, Number(event.target.value) || 0) })}
            />
          </label>
          <label>
            {t("settings.key")}
            <input
              type="password"
              value={draft.key}
              placeholder={t("providers.key.keep")}
              onChange={(event) => setDraft({ ...draft, key: event.target.value })}
            />
          </label>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setDraft(null)}>
              {t("providers.cancel")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy || draft.base.trim() === "" || draft.model.trim() === ""}>
              {t("providers.save")}
            </button>
          </div>
        </form>
      )}

      <p className={`modal-status ${failed !== "" ? "bad" : note !== "" ? "ok" : ""}`} role="status" aria-live="polite">
        {failed !== "" ? failed : note}
      </p>
    </section>
  );
}

/** What the next teacher call would carry, for one named lesson. The lesson is
 * picked here rather than inherited from the shell: settings live at their own
 * address, so «the lesson you were just in» is not on screen — and counts
 * without a named lesson would be a number with no source. The parts come from
 * the server as a closed list; a zero row stays, because «the map rides as 0
 * nodes» is a promise and a missing row is only silence. */
export function OutboundSection(props: { t: Translator }): React.ReactElement {
  const t = props.t;
  const [lessons, setLessons] = useState<SessionRow[] | null>(null);
  const [picked, setPicked] = useState("");
  const [plan, setPlan] = useState<OutboundView | null>(null);
  const [broken, setBroken] = useState<FailureState | null>(null);

  useEffect(() => {
    api
      .sessions()
      .then((rows) => {
        setLessons(rows);
        // The server lists the most recently touched lesson first: that is the
        // one whose numbers a person expects to see, and the picker names it.
        if (rows[0]?.id !== undefined) setPicked(rows[0].id);
      })
      .catch((error: unknown) => setBroken(failureKind(error)));
  }, []);

  useEffect(() => {
    if (picked === "") return;
    setBroken(null);
    setPlan(null);
    api
      .outbound(picked)
      .then(setPlan)
      .catch((error: unknown) => setBroken(failureKind(error)));
  }, [picked]);

  if (broken !== null) return <StateScreen state={broken} t={t} />;
  if (lessons === null) return <StateScreen state="loading" t={t} />;
  if (lessons.length === 0) return <p className="state">{t("outbound.none")}</p>;

  const counted = lessons.find((lesson) => lesson.id === picked)?.title ?? "";
  return (
    <section className="outbound" aria-label={t("settings.tab.outbound")}>
      <label className="outbound-pick">
        {t("outbound.pick")}
        <select className="outbound-select" value={picked} onChange={(event) => setPicked(event.target.value)}>
          {lessons.map((lesson) => (
            <option key={lesson.id} value={lesson.id}>
              {lesson.title}
            </option>
          ))}
        </select>
      </label>
      <p className="section-note">{t("outbound.pick.hint")}</p>
      {plan === null ? (
        <StateScreen state="loading" t={t} />
      ) : (
        <>
          <table className="outbound-table">
            <caption>{t("outbound.caption", { title: counted })}</caption>
            <thead>
              <tr>
                <th scope="col">{t("outbound.col.part")}</th>
                <th scope="col">{t("outbound.col.count")}</th>
                <th scope="col">{t("outbound.col.chars")}</th>
              </tr>
            </thead>
            <tbody>
              {plan.parts.map((part) => (
                <tr key={part.part}>
                  <th scope="row">{t(`outbound.part.${part.part}`)}</th>
                  <td>{part.count}</td>
                  <td>{part.chars === 0 ? "—" : part.chars}</td>
                </tr>
              ))}
              <tr className="outbound-total">
                <th scope="row">{t("outbound.total")}</th>
                <td />
                <td>{plan.chars}</td>
              </tr>
            </tbody>
          </table>
          <p className="section-note">{t("outbound.source")}</p>
        </>
      )}
    </section>
  );
}

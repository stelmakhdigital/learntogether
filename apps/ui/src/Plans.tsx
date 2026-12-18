import { useEffect, useMemo, useState } from "react";
import { api, type RoadmapRow } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { failureText } from "./lib/failure.ts";

/** Планы: путь к цели, один раз выведенный из рёбер requires. Галочка шага —
 * не обещание, а состояние узла: пережит и держится на четвёрке — сделан.
 * Шаг зовёт на карту (где он живёт) и на урок (чтобы его пройти). */
export function Plans(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  onPickNode: (id: string) => void;
  onStudy: (title: string) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const [plans, setPlans] = useState<RoadmapRow[] | null>(null);
  const [goals, setGoals] = useState<{ id: string; title: string }[]>([]);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState("");

  const load = (): void => {
    setBroken("");
    api
      .roadmaps()
      .then((r) => setPlans(r.roadmaps))
      .catch((error: unknown) => setBroken(failureText(error, props.t)));
  };
  useEffect(load, []);
  // цель выбирается из намеченного: aim-узлы первые, за ними всё остальное
  useEffect(() => {
    api
      .graph()
      .then((g) => {
        const aims = g.nodes.filter((n) => n.kind === "aim");
        const rest = g.nodes.filter((n) => n.kind !== "aim");
        setGoals([...aims, ...rest].slice(0, 400).map((n) => ({ id: n.id, title: n.title })));
        if (aims[0] !== undefined) setGoal(aims[0].id);
      })
      .catch(() => {
        /* без графа список целей пуст — создание само скажет, что не так */
      });
  }, []);

  const create = (): void => {
    if (title.trim() === "" || goal === "" || busy) return;
    setBusy(true);
    api
      .createRoadmap(title.trim(), goal)
      .then((roadmap) => {
        setPlans((current) => [...(current ?? []), roadmap]);
        setTitle("");
      })
      .catch((error: unknown) => props.onError(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  const remove = (id: string): void => {
    api
      .deleteRoadmap(id)
      .then(() => setPlans((current) => (current ?? []).filter((r) => r.id !== id)))
      .catch((error: unknown) => props.onError(failureText(error, props.t)));
  };

  const progress = useMemo(
    () => new Map((plans ?? []).map((p) => [p.id, p.steps.filter((s) => s.done).length])),
    [plans],
  );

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
  if (plans === null) return <p className="state">{props.t("state.loading")}</p>;
  return (
    <div className="plans">
      <form
        className="plans-new"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <input
          className="plans-new-title"
          type="text"
          aria-label={props.t("plans.new.title")}
          placeholder={props.t("plans.new.title")}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <select
          className="plans-new-goal"
          aria-label={props.t("plans.new.goal")}
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
        >
          {goals.length === 0 && <option value="">{props.t("plans.new.goal.empty")}</option>}
          {goals.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>
        <button className="btn-primary" type="submit" disabled={busy || title.trim() === "" || goal === ""}>
          <Icon name="plus" />
          {props.t("plans.new.add")}
        </button>
      </form>
      {plans.length === 0 && (
        <div className="empty-plate">
          <p className="empty-title">{props.t("plans.empty.title")}</p>
          <p className="empty-line">{props.t("plans.empty.line")}</p>
        </div>
      )}
      <ul className="plans-list">
        {plans.map((plan) => {
          const done = progress.get(plan.id) ?? 0;
          const current = plan.steps.find((s) => !s.done);
          return (
            <li className="plans-card" key={plan.id}>
              <div className="plans-card-head">
                <p className="plans-card-title" title={plan.goalTitle}>
                  {plan.title}
                </p>
                <span className="plans-card-progress">
                  {props.t("plans.progress", { done: String(done), total: String(plan.steps.length) })}
                </span>
                <button
                  className="icon-btn plans-card-delete"
                  aria-label={props.t("plans.delete", { title: plan.title })}
                  onClick={() => remove(plan.id)}
                >
                  <Icon name="trash" />
                </button>
              </div>
              <ol className="plans-steps">
                {plan.steps.map((step) => (
                  <li className={`plans-step${step.done ? " is-done" : ""}`} key={step.id}>
                    <span className="plans-step-mark" aria-hidden="true" />
                    <button
                      type="button"
                      className="plans-step-title"
                      title={step.title}
                      onClick={() => props.onPickNode(step.id)}
                    >
                      {step.title === "" ? props.t("plans.step.gone") : step.title}
                    </button>
                    {current?.id === step.id && (
                      <button type="button" className="btn-ghost btn-sm plans-step-study" onClick={() => props.onStudy(step.title)}>
                        {props.t("plans.study")}
                      </button>
                    )}
                    <span className="plans-step-status">{step.done ? props.t("plans.step.done") : ""}</span>
                  </li>
                ))}
              </ol>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

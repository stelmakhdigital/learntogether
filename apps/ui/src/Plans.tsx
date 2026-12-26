import { useEffect, useMemo, useRef, useState } from "react";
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
  /** шапка листа называет содержимое до прокрутки: «1 план · 1 шаг» */
  onTotals: (totals: { plans: number; steps: number }) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const [plans, setPlans] = useState<RoadmapRow[] | null>(null);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  // предзаполнение цели не должно затирать то, что человек уже начал писать
  const goalRef = useRef("");
  goalRef.current = goal;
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
        // цель предзаполняется первой намеченной вершиной карты: поле можно
        // переписать своими словами, путь соберётся от названного узла
        const aim = g.nodes.find((n) => n.kind === "aim");
        if (aim !== undefined && goalRef.current === "") setGoal(aim.title);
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

  useEffect(() => {
    if (plans === null) return;
    props.onTotals({ plans: plans.length, steps: plans.reduce((sum, p) => sum + p.steps.length, 0) });
  }, [plans, props]);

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
        {/* поле называется подписью над ним, а не подсказкой внутри:placeholder
            исчезает вместе с первым символом, и человек остаётся
            с полем, о котором он уже не помнит, что это (шаблон .field) */}
        <label className="plans-field">
          <span>{props.t("plans.new.title")}</span>
          <input
            className="plans-new-title"
            type="text"
            placeholder={props.t("plans.new.placeholder")}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="plans-field">
          <span>{props.t("plans.new.goal")}</span>
          {/* цель формулируется словами, а не выбирается адресом узла: путь
              соберётся от того узла карты, который назван этой фразой */}
          <textarea
            className="plans-new-goal"
            rows={3}
            placeholder={props.t("plans.new.goal.placeholder")}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
          />
        </label>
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
                  title={props.t("plans.delete", { title: plan.title })}
                  data-hint={props.t("plans.delete", { title: plan.title })}
                  onClick={() => remove(plan.id)}
                >
                  <Icon name="close" />
                </button>
              </div>
              <div className="plans-card-progressbar" aria-hidden="true">
                <span style={{ width: `${plan.steps.length === 0 ? 0 : Math.round((done / plan.steps.length) * 100)}%` }} />
              </div>
              <ol className="plans-steps">
                {plan.steps.map((step) => (
                  <li className={`plans-step${step.done ? " is-done" : ""}${current?.id === step.id ? " is-current" : ""}`} key={step.id}>
                    <span className="plans-step-mark" aria-hidden="true">
                      <Icon name={step.done ? "check" : "target"} />
                    </span>
                    <span className="plans-step-main">
                      <button
                        type="button"
                        className="plans-step-title"
                        title={step.title}
                        onClick={() => props.onPickNode(step.id)}
                      >
                        {step.title === "" ? props.t("plans.step.gone") : step.title}
                      </button>
                      {/* чем шаг занят — не только «знаю/не знаю»: узлы, которые
                          он за собой тянет, видно до первого клика */}
                      <span className="plans-step-status">
                        {step.done
                          ? props.t("plans.step.done")
                          : step.nodes === 0
                            ? props.t("plans.step.new")
                            : `${props.t("plans.step.new")} · ${tNodes(props.t, step.nodes)}`}
                      </span>
                    </span>
                    {current?.id === step.id && (
                      <button type="button" className="btn-ghost btn-sm plans-step-study" onClick={() => props.onStudy(step.title)}>
                        <Icon name="play" />
                        {props.t("plans.study")}
                      </button>
                    )}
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

/** «12 узлов» — склонение берётся там же, где у рейла, а не сочиняется заново. */
function tNodes(t: (key: string, vars?: Record<string, string>) => string, n: number): string {
  const one = n % 10 === 1 && n % 100 !== 11;
  const few = [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100);
  return t(one ? "count.node.one" : few ? "count.node.few" : "count.node.many", { n: String(n) });
}

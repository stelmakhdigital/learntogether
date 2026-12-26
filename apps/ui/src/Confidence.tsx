import { CONFIDENCE_STEPS } from "./lib/confidence.ts";

/** The same ladder in every place a learner states how sure they are: one
 * silent stop («не указывать» — nothing leaves the browser) and three real
 * ones. A slider asked for a precision nobody has and ate 260px of rail on a
 * phone; four plates scan in one glance. */
export function ConfidenceSteps(props: {
  percent: number;
  onChange: (percent: number) => void;
  t: (key: string, vars?: Record<string, string>) => string;
  disabled?: boolean;
  /** the answer strip in the lesson composer is narrow: shorter wrapper */
  mini?: boolean;
}): React.ReactElement {
  const disabled = props.disabled === true;
  return (
    <div className={`confidence${props.mini === true ? " confidence-mini" : ""}`}>
      <span>{props.t("lesson.confidence")}</span>
      <span className="stepper" role="group" aria-label={props.t("lesson.confidence")}>
        {CONFIDENCE_STEPS.map((stop) => (
          <button
            key={stop}
            type="button"
            disabled={disabled}
            aria-pressed={props.percent === stop}
            onClick={() => props.onChange(stop)}
            title={stop === 0 ? props.t("lesson.confidence.none.hint") : undefined}
          >
            {stop === 0 ? props.t("lesson.confidence.none") : `${stop}%`}
          </button>
        ))}
      </span>
    </div>
  );
}

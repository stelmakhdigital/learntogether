import { useEffect, useRef } from "react";
import type { Journal } from "./api.ts";
import type { Key } from "./i18n.ts";

type Translate = (key: Key, params?: Record<string, string | number>) => string;
import { trimPlan } from "./rail.ts";

/**
 * The right column: the teacher's plan and what the learner holds. Every row
 * here has a source event in the base (design/wave2-rail) — the screen says
 * nothing the server did not write. Below 621px it folds into one summary
 * line above the feed and opens on the full width from there.
 */
export function Rail({ rail, t }: { rail: Journal["state"]["rail"]; t: Translate }) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // Open by default only where it does not eat the feed's width; the fold
    // on a phone is the design, the wide column is the desktop.
    if (details.current !== null && window.matchMedia("(min-width: 621px)").matches) {
      details.current.open = true;
    }
  }, []);
  const { rows, more } = trimPlan(rail.plan);
  return (
    <details className="rail" ref={details}>
      <summary className="rail-summary">
        {t("rail.summary", { plan: rail.plan.length, held: rail.held.length })}
      </summary>
      <div className="rail-body">
        {rows.length > 0 && (
          <>
            <h2>{t("rail.plan")}</h2>
            <ul className="rail-plan">
              {rows.map((node) => (
                <li key={node.id} className={`rail-node ${node.status}`} title={node.id}>
                  <span className="rail-marker" aria-hidden={true}>
                    {node.status === "done" ? "✓" : node.status === "now" ? "←" : "·"}
                  </span>
                  <span className="vh">{t(`rail.status.${node.status}`)}</span>
                  <span className="rail-title">
                    {node.title}
                    {node.status === "now" && <span className="rail-why">{node.why}</span>}
                  </span>
                </li>
              ))}
              {more > 0 && (
                <li className="rail-more" aria-hidden={false}>
                  {t("rail.more", { count: more })}
                </li>
              )}
            </ul>
          </>
        )}
        <h2>{t("rail.held")}</h2>
        {rail.held.length === 0 ? (
          <p className="rail-held-empty">{t("rail.held.empty")}</p>
        ) : (
          <ul className="rail-held">
            {rail.held.map((text, index) => (
              <li key={index}>«{text}»</li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

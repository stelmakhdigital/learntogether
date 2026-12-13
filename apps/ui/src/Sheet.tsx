import { useRef, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import { useFocusReturn } from "./lib/focus.ts";
import type { SheetState } from "./lib/shell.ts";

/** A surface over the map. Not aria-modal: the map behind it is real and stays in
 * the tab order, so a sheet has to earn focus and give it back instead of walling
 * the page off. Contract: docs/shell.md.
 */

type Props = {
  label: string;
  closeLabel: string;
  /** names of the three heights; the segment shows glyphs, these say them out */
  stateLabels: Record<SheetState, string>;
  state: SheetState;
  /** what a collapsed sheet says about its content (a lesson's phase); peek
   * must answer «what is open here» without unfolding — see docs/shell.md */
  peekNote?: string | undefined;
  /** true — the content brings its own dense header (a lesson): the sheet title
   * folds into the accessible name and the controls become a corner pill. */
  compact?: boolean;
  onState: (state: SheetState) => void;
  onClose: () => void;
  children: ReactNode;
};

export function Sheet(props: Props): React.ReactElement {
  const box = useRef<HTMLDivElement>(null);
  useFocusReturn(box);

  return (
    <div
      ref={box}
      className={`sheet sheet-${props.state}${props.compact === true ? " sheet-compact" : ""}`}
      role="dialog"
      aria-label={props.label}
      tabIndex={-1}
    >
      {/* The grabber says «this sheet lifts», and it is decoration: the states
          are the segment, which shows all three heights at once instead of
          hiding them behind one button you have to press blind (docs/shell.md). */}
      <span className="grabber" aria-hidden="true" />
      {/* a compact sheet has no visible head, so peek carries the identity itself */}
      {props.compact === true ? (
        <div className="sheet-peek-line">
          <span className="sheet-peek-title">{props.label}</span>
          {props.peekNote === undefined ? null : <span className="phase">{props.peekNote}</span>}
        </div>
      ) : null}
      <div className="sheet-head">
        <h2 className={props.compact === true ? "sheet-title visually-hidden" : "sheet-title"}>{props.label}</h2>
        <div className="seg" role="group" aria-label={props.label}>
          {(["peek", "half", "full"] as const).map((state) => (
            <button
              key={state}
              type="button"
              aria-label={props.stateLabels[state]}
              title={props.stateLabels[state]}
              data-hint={props.stateLabels[state]}
              aria-pressed={props.state === state}
              onClick={() => props.onState(state)}
            >
              <Icon name={state === "peek" ? "down" : state === "half" ? "frame" : "up"} />
            </button>
          ))}
        </div>
        <button
          type="button"
          className="sheet-close btn-ghost"
          aria-label={props.closeLabel}
          title={props.closeLabel}
          data-hint={props.closeLabel}
          onClick={props.onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet-body">{props.children}</div>
    </div>
  );
}

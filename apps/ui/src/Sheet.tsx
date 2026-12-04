import { useRef, type ReactNode } from "react";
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
      <div className="sheet-head">
        <h2 className={props.compact === true ? "sheet-title visually-hidden" : "sheet-title"}>{props.label}</h2>
        <div className="seg" role="group" aria-label={props.label}>
          {(["peek", "half", "full"] as const).map((state) => (
            <button
              key={state}
              type="button"
              aria-label={props.stateLabels[state]}
              title={props.stateLabels[state]}
              aria-pressed={props.state === state}
              onClick={() => props.onState(state)}
            >
              {state === "peek" ? "↓" : state === "half" ? "▣" : "↑"}
            </button>
          ))}
        </div>
        <button type="button" className="sheet-close btn-ghost" aria-label={props.closeLabel} onClick={props.onClose}>
          {"✕"}
        </button>
      </div>
      <div className="sheet-body">{props.children}</div>
    </div>
  );
}

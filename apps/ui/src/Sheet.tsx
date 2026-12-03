import { useEffect, useRef, type ReactNode } from "react";
import type { SheetState } from "./lib/shell.ts";

/** A surface over the map. Not aria-modal: the map behind it is real and stays in
 * the tab order, so a sheet has to earn focus and give it back instead of walling
 * the page off. Contract: docs/shell.md.
 */

type Props = {
  label: string;
  closeLabel: string;
  /** two wordings for one button: at the top it lowers, at peek it raises */
  raiseLabel: string;
  lowerLabel: string;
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
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    // Focus belongs to the surface that just arrived; the map must not steal it back.
    box.current?.focus({ preventScroll: true });
    return (): void => {
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      ref={box}
      className={`sheet sheet-${props.state}${props.compact === true ? " sheet-compact" : ""}`}
      role="dialog"
      aria-label={props.label}
      tabIndex={-1}
    >
      <div className="sheet-head">
        <h2 className={props.compact === true ? "sheet-title visually-hidden" : "sheet-title"}>{props.label}</h2>
        {/* One button walks the states: ↑ from peek/half, ↓ from full.
            All three stay reachable from the keyboard too (docs/shell.md). */}
        <button
          type="button"
          className="sheet-step"
          aria-label={props.state === "full" ? props.lowerLabel : props.raiseLabel}
          title={props.state === "full" ? props.lowerLabel : props.raiseLabel}
          onClick={() => props.onState(props.state === "full" ? "half" : props.state === "peek" ? "half" : "full")}
        >
          {props.state === "full" ? "↓" : "↑"}
        </button>
        <button type="button" className="sheet-close btn-ghost" aria-label={props.closeLabel} onClick={props.onClose}>
          {"✕"}
        </button>
      </div>
      <div className="sheet-body">{props.children}</div>
    </div>
  );
}

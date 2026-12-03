import { useEffect, useRef, type ReactNode } from "react";
import type { SheetState } from "./lib/shell.ts";

/** A surface over the map. Not aria-modal: the map behind it is real and stays in
 * the tab order, so a sheet has to earn focus and give it back instead of walling
 * the page off. Contract: docs/shell.md.
 */

type Props = {
  label: string;
  sizeLabel: string;
  closeLabel: string;
  stateLabels: Record<SheetState, string>;
  state: SheetState;
  onState: (state: SheetState) => void;
  onClose: () => void;
  children: ReactNode;
};

const ORDER: SheetState[] = ["peek", "half", "full"];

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
    <div ref={box} className={`sheet sheet-${props.state}`} role="dialog" aria-label={props.label} tabIndex={-1}>
      <div className="sheet-head">
        <h2 className="sheet-title">{props.label}</h2>
        <div className="sheet-seg" role="group" aria-label={props.sizeLabel}>
          {ORDER.map((state) => (
            <button
              key={state}
              type="button"
              aria-pressed={state === props.state ? "true" : "false"}
              aria-label={props.stateLabels[state]}
              title={props.stateLabels[state]}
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

import { useRef, useState, type ReactNode } from "react";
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
  /** what the three head tools do; the glyphs are the same on every surface,
   * so the names come in from the dictionary instead of being guessed per sheet */
  toolLabels: { collapse: string; expand: string; wide: string; narrow: string };
  state: SheetState;
  /** what a collapsed sheet says about its content (a lesson's phase); peek
   * must answer «what is open here» without unfolding — see docs/shell.md */
  peekNote?: string | undefined;
  /** true — the content brings its own dense header (a lesson): the sheet title
   * folds into the accessible name and the controls become a corner pill. */
  compact?: boolean;
  /** one quiet line after the title — what is counted here («планов 1»,
   * «30 цепочек · 30 узлов»); the surface says what it holds before you scroll */
  eyebrow?: string | undefined;
  backLabel?: string | undefined;
  /** sunken band under the head: a hint plus the controls that filter the body */
  meta?: ReactNode;
  onState: (state: SheetState) => void;
  onClose: () => void;
  children: ReactNode;
};

export function Sheet(props: Props): React.ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useFocusReturn(box);
  const collapsed = props.state === "peek";
  const collapseLabel = collapsed ? props.toolLabels.expand : props.toolLabels.collapse;
  const wideLabel = wide ? props.toolLabels.narrow : props.toolLabels.wide;

  return (
    <div
      ref={box}
      className={`sheet sheet-${props.state}${props.compact === true ? " sheet-compact" : ""}${
        wide ? " sheet-wide" : ""
      }`}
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
        {props.compact === true ? null : (
          <button
            type="button"
            className="icon-btn sheet-back"
            aria-label={props.backLabel ?? props.closeLabel}
            title={props.backLabel ?? props.closeLabel}
            data-hint={props.backLabel ?? props.closeLabel}
            onClick={props.onClose}
          >
            <Icon name="left" />
          </button>
        )}
        <h2 className={props.compact === true ? "sheet-title visually-hidden" : "sheet-title"}>{props.label}</h2>
        {props.compact === true || props.eyebrow === undefined ? null : (
          <span className="sheet-eyebrow">{props.eyebrow}</span>
        )}
        {/* The reference keeps three tools at the corner of every panel:
            collapse the height, take the width, close. Both of them change a
            real box now — a tool that paints a state nothing obeys is a lie. */}
        <div className="sheet-tools">
          <button
            type="button"
            className="icon-btn sheet-tool"
            aria-label={collapseLabel}
            title={collapseLabel}
            data-hint={collapseLabel}
            aria-pressed={collapsed}
            onClick={() => props.onState(collapsed ? "full" : "peek")}
          >
            <Icon name="down" />
          </button>
          <button
            type="button"
            className="icon-btn sheet-tool"
            aria-label={wideLabel}
            title={wideLabel}
            data-hint={wideLabel}
            aria-pressed={wide}
            onClick={() => setWide((current) => !current)}
          >
            <Icon name="expand" />
          </button>
          <button
            type="button"
            className="icon-btn sheet-tool"
            aria-label={props.closeLabel}
            title={props.closeLabel}
            data-hint={props.closeLabel}
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </div>
      </div>
      {props.meta === undefined ? null : <div className="sheet-meta">{props.meta}</div>}
      <div className="sheet-body">{props.children}</div>
    </div>
  );
}

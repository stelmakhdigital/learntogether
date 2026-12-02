import type { ReactElement } from "react";

/** The states every data screen must distinguish. An error never hides under
 * an empty screen, and «no server» never pretends to be «no data». */
export type ScreenState = "loading" | "empty" | "error" | "offline" | "auth";

export function StateScreen(props: {
  state: Exclude<ScreenState, "empty">;
  t: (key: string) => string;
  onRetry?: () => void;
}): ReactElement {
  return (
    <div className={`state state-${props.state}`} role={props.state === "loading" ? "status" : "alert"}>
      {props.state === "loading" && <span className="spinner" aria-hidden="true"></span>}
      <p>{props.t(`state.${props.state}`)}</p>
      {props.onRetry && (
        <button onClick={props.onRetry}>{props.t("state.retry")}</button>
      )}
    </div>
  );
}

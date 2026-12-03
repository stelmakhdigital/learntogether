import { useEffect, useRef, type RefObject } from "react";

/** Surfaces come and go; the thing that opened one must get the focus back when
 * it leaves, or the keyboard lands somewhere the person never looked at. One
 * hook for sheets and modals alike — a surface that forgets this is a trap.
 */
export function useFocusReturn<T extends HTMLElement>(target: RefObject<T | null>): void {
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    target.current?.focus({ preventScroll: true });
    return (): void => {
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
    // mount only: the surface is remounted per surface (Sheet keys on it), and a
    // re-run here would steal the focus back on every repaint
  }, [target]);
}

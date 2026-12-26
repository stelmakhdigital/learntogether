import type { ReactNode } from "react";

/**
 * Icon set: inline SVG, one stroke family (24-grid, round caps).
 *
 * Unicode glyphs (⌕ ☰ ✕ ↵) rendered at whatever size the system font
 * fallback happens to draw — the same button looked half-empty next to a
 * filled one. One set with one optical size is the fix; a look may restyle
 * `strokeWidth` and size through CSS, never the path.
 * Sizes come from CSS (svg inherits the button's --icon-size), never from
 * per-call props, so a family has exactly one size per control class.
 */
const PATHS = {
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  menu: (
    <>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  pencil: <path d="M4.5 19.5h4L20 8a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3z" />,
  trash: (
    <>
      <path d="M5 7h14" />
      <path d="M9.5 7V4.5h5V7" />
      <path d="M7 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h5.2a1.5 1.5 0 0 0 1.5-1.4L17 7" />
      <path d="M10 11v5.5M14 11v5.5" />
    </>
  ),
  down: <path d="M5.5 9.5L12 16l6.5-6.5" />,
  up: <path d="M5.5 14.5L12 8l6.5 6.5" />,
  frame: <rect x="5" y="5" width="14" height="14" rx="2" />,
  /* «во всю ширину» — уголки наружу, как #i-frame у референса, а не квадрат */
  expand: (
    <>
      <path d="M4 9V4h5" />
      <path d="M20 15v5h-5" />
      <path d="M15 4h5v5" />
      <path d="M9 20H4v-5" />
    </>
  ),
  collapse: (
    <>
      <path d="M13.5 6L7.5 12l6 6" />
      <path d="M19.5 6l-6 6 6 6" />
    </>
  ),
  send: (
    <>
      <path d="M9 10l-5 5 5 5" />
      <path d="M4 15h10a5 5 0 0 0 5-5V4" />
    </>
  ),
  enter: (
    <>
      <path d="M9 10l-5 5 5 5" />
      <path d="M4 15h11a4 4 0 0 0 4-4V5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  play: <path d="M8 5.5v13l10-6.5L8 5.5Z" />,
  book: (
    <>
      <path d="M5 4h14v13.5H7a2 2 0 0 0-2 2z" />
      <path d="M5 17.5A2 2 0 0 1 7 15.5h12" />
    </>
  ),
  graph: (
    <>
      <circle cx="7" cy="6.5" r="2.3" />
      <circle cx="17" cy="7" r="2.3" />
      <circle cx="9.5" cy="17" r="2.3" />
      <path d="M9.2 7.2l5.6-.3M8.4 8.7l.8 6M11.4 15.8l4.4-6.6" />
    </>
  ),
  stack: (
    <>
      <path d="M4 8l8-4 8 4-8 4z" />
      <path d="M4 12.5l8 4 8-4" />
      <path d="M4 17l8 4 8-4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  left: <path d="M15 5.5L8.5 12l6.5 6.5" />,
  /* «назад» по шаблону — стрела со древком (#i-arrow-l), не шеврон:
     шеврон читается как «свернуть», а не «вернуться к ленте» */
  back: (
    <>
      <path d="M20 12H4" />
      <path d="M4 12l6-6" />
      <path d="M4 12l6 6" />
    </>
  ),
  /* #i-alert: треугольник с палочкой — сигнал несогласия, а не флажок */
  alert: (
    <>
      <path d="M12 4l9 15.5H3L12 4Z" />
      <path d="M12 10v4" />
      <path d="M12 16.6h.01" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  legend: (
    <>
      <circle cx="6.5" cy="7" r="1.8" />
      <circle cx="6.5" cy="16.5" r="1.8" />
      <path d="M11 7h8M11 16.5h8" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.4" />
    </>
  ),
  layers: (
    <>
      <path d="M4 7h13" />
      <path d="M4 12h9" />
      <path d="M4 17h13" />
    </>
  ),
  chain: (
    <>
      <path d="M9.5 14.5l5-5" />
      <path d="M11 6.5l1.8-1.8a3.4 3.4 0 0 1 4.8 4.8L15.8 11.3" />
      <path d="M13 17.5l-1.8 1.8a3.4 3.4 0 0 1-4.8-4.8L8.2 12.7" />
    </>
  ),
  file: (
    <>
      <path d="M6.5 3.5h7L18 8v12.5H6.5z" />
      <path d="M13 3.5V8h4.6" />
      <path d="M9.2 12.5h5.6" />
      <path d="M9.2 16h3.6" />
    </>
  ),
  spark: (
    <>
      <path d="M11 4.2l1.6 4 4 1.6-4 1.6-1.6 4-1.6-4-4-1.6 4-1.6z" />
      <path d="M18.2 15.4l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" />
    </>
  ),
  flag: (
    <>
      <path d="M6.5 20.5V4.2" />
      <path d="M6.5 5h11l-2.2 4.2 2.2 4.2h-11" />
    </>
  ),
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; className?: string }): ReactNode {
  return (
    <svg
      className={props.className ? `icon ${props.className}` : "icon"}
      data-icon={props.name}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[props.name]}
    </svg>
  );
}

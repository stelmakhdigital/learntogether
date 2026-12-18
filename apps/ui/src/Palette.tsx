// Command palette: one call for everything the keyboard can reach. Ctrl/Cmd+K
// opens it; it searches lessons (already loaded), map nodes (server search) and
// the standing actions of the shell. Escape and Enter are owned by the list;
// the parent keeps focus return, the palette just reports the pick.
import { useEffect, useRef, useState } from "react";
import { api, type SearchResult, type SessionRow } from "./api.ts";
import { Icon } from "./Icon.tsx";

type Action = { id: string; label: string; run: () => void };
type Item =
  | { group: "action"; key: string; id: string; label: string }
  | { group: "lesson"; key: string; id: string; label: string }
  | { group: "node"; key: string; id: string; label: string };

export function Palette(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  sessions: SessionRow[];
  actions: Action[];
  onPickLesson: (id: string) => void;
  onPickNode: (id: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const [query, setQuery] = useState("");
  const [nodes, setNodes] = useState<SearchResult[]>([]);
  const [picked, setPicked] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const q = query.trim();
    const mine = ++seq.current;
    if (q === "") {
      setNodes([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .search(q)
        .then((r) => {
          if (seq.current === mine) setNodes(r.results ?? []);
        })
        .catch(() => {
          if (seq.current === mine) setNodes([]);
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [query]);

  const q = query.trim().toLowerCase();
  const actions = props.actions.filter((a) => q === "" || a.label.toLowerCase().includes(q));
  const lessons = props.sessions.filter((s) => q === "" || s.title.toLowerCase().includes(q)).slice(0, 6);
  const nodeHits = nodes.slice(0, 6);

  const items: Item[] = [
    ...actions.map((a): Item => ({ group: "action", key: `a:${a.id}`, id: a.id, label: a.label })),
    ...lessons.map((s): Item => ({ group: "lesson", key: `l:${s.id}`, id: s.id, label: s.title })),
    ...nodeHits.map((n): Item => ({ group: "node", key: `n:${n.id}`, id: n.id, label: n.title })),
  ];
  const pick = (item: Item | undefined): void => {
    if (item === undefined) return;
    if (item.group === "action") {
      const action = props.actions.find((a) => a.id === item.id);
      action?.run();
    } else if (item.group === "lesson") {
      props.onPickLesson(item.id);
    } else {
      props.onPickNode(item.id);
    }
    props.onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.t("palette.title")}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div className="palette">
        <div className="palette-field">
          <Icon name="search" className="capsule-icon" />
          <input
            ref={field}
            value={query}
            placeholder={props.t("palette.ph")}
            aria-label={props.t("palette.ph")}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setPicked((p) => Math.min(p + 1, items.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setPicked((p) => Math.max(p - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                pick(items[picked]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                props.onClose();
              }
            }}
          />
          <kbd className="palette-kbd">↵</kbd>
        </div>
        {items.length === 0 ? (
          <p className="state">{props.t("palette.none")}</p>
        ) : (
          <ul className="palette-list" role="listbox" aria-label={props.t("palette.title")}>
            {items.map((item, index) => {
              const firstOfGroup = index === 0 || items[index - 1]?.group !== item.group;
              return (
                <li key={item.key} role="presentation">
                  {firstOfGroup && <p className="micro">{props.t(`palette.group.${item.group}`)}</p>}
                  <button
                    role="option"
                    aria-selected={index === picked}
                    className={index === picked ? "palette-item is-picked" : "palette-item"}
                    onMouseEnter={() => setPicked(index)}
                    onClick={() => pick(item)}
                  >
                    <Icon name={item.group === "node" ? "graph" : item.group === "lesson" ? "book" : "gear"} className="nav-icon" />
                    <span className="palette-item-title">{item.label}</span>
                    {index === picked && <kbd className="capsule-result-hint">↵</kbd>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

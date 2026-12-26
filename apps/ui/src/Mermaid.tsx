import { useEffect, useRef, useState } from "react";
import { translate, type Lang } from "./i18n.ts";
import { normalizeDiagram } from "./lib/diagram.ts";

/* mermaid и dompurify приходят динамическим import'ом: урок без схем не
 * платит за парсер ни байтом, а чанк доезжает только когда лента реально
 * сказала ```mermaid. Строки HTML лента не печатает нигде — этот файл единственное
 * исключение, и оно закрыто с двух сторон: securityLevel strict у mermaid
 * и DOMPurify поверх результата. */

let seq = 0;

/** Version bump every time the look or theme flips: the SVG is generated with
 * the palette of its moment, a diagram must not stay coal-dark in a paper world. */
function usePaletteStamp(): number {
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setStamp((n) => n + 1));
    observer.observe(document.documentElement, {
      attributeFilter: ["data-look", "data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return stamp;
}

export function Mermaid(props: { source: string }): React.ReactElement {
  const box = useRef<HTMLSpanElement>(null);
  const stamp = usePaletteStamp();
  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    let dead = false;
    el.textContent = "";
    el.dataset["state"] = "loading";
    // палитра берётся с самого контейнера, не с :root: лист урока носит
    // пергамент локальной подменой токенов, и :root остаётся тёмным —
    // иначе схема ложится на бумагу чёрным кластером
    const cs = getComputedStyle(el);
    const token = (name: string, fallback: string): string => cs.getPropertyValue(name).trim() || fallback;
    const theme = {
      background: "transparent",
      primaryColor: token("--bg-raised", "#101310"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      primaryBorderColor: token("--line-strong", "#3a3f3a"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      primaryTextColor: token("--ink", "#d8ded6"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      secondaryColor: token("--bg-sunken", "#050605"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      tertiaryColor: token("--bg-raised", "#101310"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      lineColor: token("--ink-muted", "#8b948a"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      textColor: token("--ink", "#d8ded6"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      edgeLabelBackground: token("--bg-raised", "#101310"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      clusterBkg: token("--bg-sunken", "#050605"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      clusterBorder: token("--line-strong", "#3a3f3a"), // ui-lint-disable-line no-hardcoded-color — fallback, когда computed style пуст
      fontFamily: token("--font-body", "system-ui, sans-serif"),
      fontSize: "13px",
    };
    void (async () => {
      const [{ default: mermaid }, { default: DOMPurify }] = await Promise.all([
        import("mermaid"),
        import("dompurify"),
      ]);
      if (dead) return;
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: theme });
      const id = `mmd-${(seq += 1)}`;
      /* ticks and «…» never reach the picture: they are markup of prose, and
       * one of them is enough for mermaid to refuse the whole scheme */
      const rendered = await mermaid.render(id, normalizeDiagram(props.source));
      if (dead) return;
      el.innerHTML = DOMPurify.sanitize(rendered.svg, { // ui-lint-disable-line no-js-xss — ввод пропущен через DOMPurify
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
      });
      // mermaid отдаёт <svg role="img"> без имени — скринридер молчит;
      // имя берём из i18n по языку документа (DOMPurify сохраняет <title>)
      const svg = el.querySelector("svg");
      if (svg !== null) {
        const lang: Lang = document.documentElement.lang.startsWith("en") ? "en" : "ru";
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = translate(lang, "mm.aria");
        svg.prepend(title);
      }
      el.dataset["state"] = "ready";
      // чертёж вставляется с id=id внутри нашего контейнера — трогать его нельзя;
      // подчищаем только служебный слой, который mermaid оставляет в body
      const stray = document.getElementById(id);
      if (stray !== null && !el.contains(stray)) stray.remove();
      document.getElementById(`d${id}`)?.remove();
    })().catch(() => {
      // битая схема не глотает урок: исходник остаётся видимым как код
      if (dead) return;
      el.textContent = props.source;
      el.dataset["state"] = "raw";
    });
    return () => {
      dead = true;
    };
  }, [props.source, stamp]);
  return <span ref={box} className="mm-diagram" data-state="loading" />;
}

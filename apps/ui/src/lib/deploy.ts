/** Вкладка, открытая до следующей сборки, — самая частая причина «в двух
 * браузерах разный интерфейс»: документ старый, сервер новый. Раз в минуту
 * сравниваем ссылку на собственный модуль с той, что отдаёт сервер, и при
 * расхождении перезагружаемся. Один no-store запрос на минуту — дешевле, чем
 * человек, который спорит с устаревшим экраном. */
export function watchForNewBuild(intervalMs = 60_000): void {
  const own = document.querySelector<HTMLScriptElement>('script[type="module"]')?.src ?? "";
  if (own === "") return;
  const check = async (): Promise<void> => {
    try {
      const html = await fetch("./", { cache: "no-store" }).then((response) => response.text());
      const found = /<script[^>]+src="([^"]+)"/.exec(html);
      const src = found?.[1];
      if (src === undefined) return;
      const next = new URL(src, location.href).href;
      if (next !== own) location.reload();
    } catch {
      /* сервер молчит: перезагружать не на что, пробуем в следующий такт */
    }
  };
  window.setInterval(() => void check(), intervalMs);
}

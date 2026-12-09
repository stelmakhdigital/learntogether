// Мок OpenAI-совместимого эндпоинта для сквозных тестов: оценщик отвечает
// строгим JSON, учитель — учебным абзацем. Только для прогонов, не продукт.
import http from "node:http";

const port = Number(process.argv[2] ?? 8100);

http
  .createServer((req, res) => {
    if (!req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const req2 = JSON.parse(body);
      const messages = req2.messages ?? [];
      const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
      const isEvaluator = typeof lastUser === "string" && lastUser.startsWith("Вопрос:");
      const content = isEvaluator
        ? JSON.stringify({ ok: true, why: "Пункты покрытия ответом названы." })
        : "Смотри: шаг против градиента — это движение вниз по склону. Если шаг мал, мы спускаемся медленно; если велик — перескакиваем минимум. Разбери на пальцах, где здесь производная потерь по параметру.";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: req2.model ?? "mock",
          choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 42, completion_tokens: 40 },
        }),
      );
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`mock model on 127.0.0.1:${port}`));

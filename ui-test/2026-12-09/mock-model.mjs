// Мок OpenAI-совместимого эндпоинта для сквозных тестов: оценщик отвечает
// строгим JSON, учитель — учебным абзацем. Только для прогонов, не продукт.
import http from "node:http";

const port = Number(process.argv[2] ?? 8100);
let teacherTurn = 0;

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
    // учитель стенда не должен выглядеть сломанным: один и тот же абзац на
    // каждый «продолжить» читался пользователями как «кнопка не работает».
    // Ротация — разные реплики, урок visibly идёт вперёд.
    const TEACHER_LINES = [
      "Смотри: шаг против градиента — это движение вниз по склону. Если шаг мал, мы спускаемся медленно; если велик — перескакиваем минимум.",
      "Давай разложим на пальцах. У нас есть холм — это функция потерь. Мы стоим на склоне и делаем шаг вниз. Размер шага задаёт производная: куда катиться и как быстро.",
      "Хороший вопрос про размер шага. Маленький шаг — точно, но медленно. Большой шаг — быстро, но можно перескочить минимум и оказаться на другом склоне. Компромисс называют learning rate.",
      "Заметь тонкость: производная показывает направление не «куда далеко», а «куда круче». Поэтому после большого шага направление может резко измениться — это видно по зигзагам на узкой долине.",
      "Собери картину: холм, склон, шаг. Если шаг согласован с кривизной долины, мы сходímeся к минимуму гладко. Если нет — начинаем метаться между склонами.",
      "Отсюда практический приём: менять шаг по ходу спуска. В начале — крупнее, ближе к минимуму — мельче. Так учатся и люди: сперба черновые наброски, потом уточнения.",
    ];
      const content = isEvaluator
        ? JSON.stringify({ ok: true, why: "Пункты покрытия ответом названы." })
        : TEACHER_LINES[teacherTurn++ % TEACHER_LINES.length];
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

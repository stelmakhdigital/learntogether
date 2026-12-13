# Бэкенд-ревизия (до раундов)

Зонд: ui-test/2026-12-10b/backend-probe.mjs — 61 живой вызов, каждая ручка по
логике продукта (roundtrip PUT, жизнь сессии/колоды с уборкой, dry-import
собственного экспорта). UI-путь: flows.mjs (кликами). Контракты: фронт зовёт
только существующие ручки, сирот нет.

| область | ручка | итог |
|---|---|---|
| здоровье | GET /health | работает |
| уроки | GET/POST/PATCH/DELETE /v1/sessions, say, turn, events?last/afterSeq | работает; удаление ждёт окончания урока (409 пока идёт — верно); учитель отвечает на turn (не на say — так устроено) |
| события | GET /v1/sessions/:id/events | polling afterSeq, не SSE — так в архитектуре; «лента молчит» на кадр-проверке = провал раунда |
| практика | practice/nodes GET/POST/DELETE | работает |
| проверка | answer, check-item, вердикт | работает (flows: вердикт за <12с) |
| повторения | reviews/queue, count, stats, answer | работает; вердикт оценщика и пустая очередь после сдачи — flows |
| цепи | GET /v1/chains | работает |
| граф | GET /v1/graph, nodes/:id, relayout preview, positions | работает; relayout: spread 120..2400, preview без apply |
| поиск | GET /v1/search?q= | работает |
| провайдер | provider GET/PUT, provider/test, providers GET/PUT, providers/:id/test | работает; PUT без apiKey сохраняет ключ, без цен — сохраняет цены |
| модели | GET /v1/settings/models, POST sessions/:id/model | работает; пресет должен существовать (400 на выдуманный — верно) |
| промпты/темы/fsrs/dиктовка | GET/PUT roundtrip | работает; fsrs: мусорные поля отсекаются на чтении |
| sidechat | sidechat, sidechat/carry | работает (carry 404 без ответа — верно) |
| материал | material, material/pdf | material работает; pdf — в flows 09-серии |
|contradiction/background/research/extract | работает; background ждёт instruction (не text) |
| диктовка | POST /v1/dictate | 503 без whisper.cpp — честнаяservice-unavailable, UI её показывает; живой звук не проверялся (whisper не установлен) |
| колоды | decks CRUD, cards/import | работает |
| данные | export, import?dry, import | работает; экспорт без ключей — проверено на своём цикле |
| обновления | POST /v1/updates/check | 400 без url, 502 на мёртвый url — верно; живой фид не проверялся |
| плагины | plugins GET, install, DELETE | install 400 на мусор; реальная установка по url не проверялась (сеть/безопасность) |
| задания | GET /v1/jobs | работает |

## Что НЕ проверено стендом (не скрыть)

- Реальный внешний провайдер: ключа в стенде нет; мок подменяет только
  генерацию — весь путь (job → учитель → чек → вердикт) пройден на моке,
  включая provider/test. С real key прогонять вручную.
- Живая диктовка (нет whisper.cpp), установка плагина по сети, живой фид
  обновлений.

## Итог

Падений сервера нет. Десять первых «FAIL» зонда — десять багов самого зонда
(форма тела PUT-кругов, dry не в том месте, say вместо turn, 202/200 ожидания);
сервер вёл себя по контракту во всех. Зонд остаётся в репозитории как часть
гейта раундов.

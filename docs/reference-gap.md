# Разбор референса (скриншоты LearnHarness 0.7.0 desktop) — и чего нам не хватает

Референсы лежат в `docs/references/` (в .gitignore, не коммитить). AGPL-чистота: смотрим
архитектуру экранов и список возможностей, не копируем код/тексты.

## Что показывает референс

### Каркас (01, 02)
- Никакой верхней шапки. Левый рельс ~380px: действия `+ TEACHING`, `PRACTICE`, `FLASHCARDS`
  (иконка + мелкие разрядки в надписи), затем `SESSIONS` + поиск + кнопка новой сессии,
  сегмент-фильтр `TEACHING / PRACTICE / ALL`, список сессий (заголовок серифом, «1m ago»
  моноширинным). Внизу рельса: `BACKGROUND AGENTS`, `SETTINGS`. Кнопка сворачивания рельса.
- Канва — почти чёрная, пустое состояние описано над композером: «New session — The teacher
  will open by probing what you already know».
- Композер внизу по центру: большой скруглённый input с кнопкой-скрепкой (файл) и квадратной
  кнопкой отправки; под ним — `Dictate` (микрофон), чип модели `Qwen3.8-Flash-Next-NVFP4 ▾`,
  чип thinking `off ▾`.
- Practice (02): то же, но пустое состояние «New practice session: pick nodes from your
  knowledge graph, describe what you want to practice, or bring your own problem» и пунктирный
  чип `Pick nodes` над композером.
- Типографика: моноширинный для UI/меты, серифный для заголовков. Плотность высокая, цвета —
  ахроматика + редкие акценты.

### Flashcards (03)
- Экран с серифным заголовком: `Pick nodes` (пунктир), `Generate`, `Generate from file...`;
  поиск `Search decks, propositions, and cues` + `Create deck`; `Review all` / `Practice all`;
  счётчик выделения + `Clear`; таблица колод: NAME / PROPOSITIONS / DUE / NEW TODAY.
- Панель `Spaced repetition`: `Current states` — New/Learning/Review/Relearning с цветными
  чипами; `Scheduled due` — столбики Overdue/Today/7 дней вперёд; `Scheduled reviews` —
  гистограмма на 14 дней назад.
- Из настроек плагина известно: FSRS-6, desired retention, learning/relearning steps,
  day starts at, generation chunk budget, модель «follow cheap slot».

### Настройки (04–11) — полноэкранная модалка с боковой навигацией
- **Providers**: модельные API-ключи (custom endpoint: base · N model · API key,
  `+ Add a provider`); SUBSCRIPTIONS: ChatGPT, GitHub Copilot, Grok — кнопка `Connect`;
  EXTERNAL CLI: Claude Code (переключатель); DICTATION: Deepgram (key ↗ not set); Language.
- **Agent**: модели по ролям — Strong (главная), Cheap (исследует, делает демо, проверяет),
  Vision (рисует и читает PDF), каждой своя thinking; Model catalog («Check Pi for new
  models» — обновление каталога); Concurrent worker requests (лимит фоновых запросов);
  TOOLS: Graph tools (наставник сверяется с картой между сессиями), Quizzing: Multiple
  choice / Free recall.
- **Prompt overrides** (06): именованные роли промптов — Predictions, Question principles,
  Jobs, Demos, Images; PROBER: Probe doctrine; PRACTICE: Base, Doctrine; SHARED: System
  prompt, Voice. У каждой: View default, `+ Add override`, In use: Default, вкл/выкл.
- **Appearance** (07, 08): сетка пресетов тем (карточки-превью с «Aa ai» и палитрой,
  бейдж DARK/LIGHT; ~10 готовых: Catppuccin-семейство, Rosé Pine, Gruvbox, Ivory, Pastel,
  NvChad), Import/Export JSON темы; поверх темы — пофайловые переопределения цветов
  (Muted text, Error, Success, Warning...), типографика: шрифт чтения (Source Sans 3),
  размер, лигатуры кода, серифные названия сессий, компактный список сессий, насыщенность
  заголовков, ширина транскрипта (слайдер до Full), адаптивная раскладка вопросов.
- **Graph** (09): Extraction вкл/выкл («off = the graph stops growing»), Graph rendering
  («off = home shows the chains view» — запасной плоский вид карты!), Extraction chunk
  budget (токенов).
- **Keyboard** (10): переназначаемые шорткаты (⌘D диктовка, ⌘, настройки, ⌘K выбор модели,
  ↑→ смена thinking, ⌘B рельс, ⌘⇧F поиск сессий, ⌘G граф, ⌘N новая сессия, ⌘F поиск по
  уроку, ? шпаргалка, F2 переименовать), «Stored on this device».
- **General** (11): версия, проверка обновлений, автообновления (старт + 24ч, установка при
  выходе).

### Плагины (12–17) — кор-плагины со своими экранами настроек
- **Coding questions**: вопросы с подсветкой и прогоном тестов установленными инструментами;
  «runs local code with your user permissions; not sandboxed».
- **Drawing Pad**: рисование поверх эталона вопроса (read-only), отправка решения вместе с
  ответом; настройки: цвет чернил по режиму темы, масштаб экспорта.
- **Flashcards**: см. выше (FSRS-6, native only, без Anki).
- **Rich code blocks**: химические структуры (SMILES), нотация (ABC), техсхемы (TikZ) —
  статические, по переключателю на каждый.
- **Community plugins**: честное предупреждение о доверии (не в песочнице, широкие права),
  «How to install a plugin», каталог-папка + rescan, download authoring skill для coding
  агента.

## Что уже есть у нас

Каркас: сервер Fastify+SQLite, события, фазы, проверки (выбор/свободный+эвалюатор), цель
урока, context digest, side-chat, граф (canvas, поиск FTS, миникарта, панель узла,
калибровка), scheduler (свой, D-011), карточки/очередь повторений, провайдер (один),
модель/thinking на урок, i18n RU/EN, 4 темы, desktop-шелл, дизайн-контракт DESIGN.md.

## Дыры против референса (по убыванию размера)

1. **Практика** — отдельный режим сессии (выбор узлов / своя задача / файл), фильтр
   TEACHING/PRACTICE, свой пустой экран и цикл (задача → решение → эталон после сдачи).
2. **Коллокации/колоды** — сущность deck, генерация карточек (из узлов, из файла), экран
   с таблицей колод, состояния FSRS-like (New/Learning/Review/Relearning + learning
   steps), гистограммы due/reviews, retention target, day start.
3. **Настройки-модалка с разделами** — Providers (несколько endpoint + subscriptions +
   dictation), Agent (роли Strong/Cheap/Vision, worker concurrency, quizzing mode),
   Prompt overrides (все роли + редактор), Appearance (пресеты превью, импорт/экспорт JSON,
   color overrides, типографика), Graph, Keyboard (rebind), General (version/updates).
4. **Плагины** — core-плагины с настройками: coding questions (песочница запуска — самая
   опасная часть), drawing pad, rich code blocks; community plugins (папка+rescan+trust).
5. **Каркас-композер** — глобальный composer с attach, dictate, модель/thinking-чипами;
   collapse рельса; practice/teaching действия в рельсе; background agents панель.
6. **Мелочи референса** — chains view графа, extraction switch + chunk budget, модель
   каталога, voice, пробер как отдельная роль, предсказания в методе.

## Порядок, в котором это строится (предложение)

Шаги 1–4 бьют по дырам 1→3→2→4 (плагины последние — они зависят от хоста настроек).
Каждый шаг: контракт в docs → код → тесты → verify → скриншоты.

## Главные экраны (18, 19) — разобраны 2026-12-11

### 18 — урок в фазе TEACHING с карточкой проверки
- Рельс: у сессии строка состояния «Waiting for your answer · just now» (статус · давность),
  у давних — дата. Панель BACKGROUND AGENTS внизу рельса: слева заголовок, справа суммарная
  стоимость `$0.0000`; строки агентов: иконка, название урока, что делает (Extraction,
  delivering result), время (18s), кнопка-флажок.
- Шапка урока: серифное название слева; справа чип PLAN, спиннер + фаза TEACHING.
- Лента: учительская проза с формулами; рамка-акцент «Unbiased: …» (главная мысль уроком).
- Карточка проверки: подпись PREDICTION; вопрос с формулой; варианты — крупные строки-ряды;
  «I don't know» — пунктирный вариант внутри карточки; CONFIDENCE — слайдер в процентах
  (риски 25/50/75) с числом справа; YOUR THINKING — textarea «Why this answer? …»;
  подсказка «↵ submits · ⇧↵ newline»; кнопка Submit answer внутри карточки справа.
- Нижняя строка (вне карточки): токены «83.7k / 1M · $0.1716» (стоимость из прайса модели),
  красный Stop-пилл, модельный чип, thinking-чип. Справа внизу — живой предпросмотр графа
  со светящимися узлами урока.

### 19 — фаза PROBING, ошибка транспорта
- Шапка: спиннер + фаза PROBING; кнопка Draw (плагин Drawing Pad).
- Реплики ученика — тёмные блоки во всю ширину с подписью YOU; между ходами — сворачиваемый
  «AGENT'S THINKING».
- Ошибка — строка с красноватым фоном во всю ширину ленты + кнопка Retry справа: текст
  ошибки не прячется, дословный (ECONNREFUSED).
- Композер «Ask, answer, or steer the lesson…»; футер: usage «7.1k / 8.2k · –», Dictate,
  чип модели, чип thinking.

### Что это меняет в плане
- Композер урока = «ask, answer, or steer»: одно поле на реплику/ответ/управление (у нас
 Say + Ответить раздельно — свести к одному входу с режимом по состоянию).
- «Не знаю» — дашед-вариант внутри вариантов, не соседняя кнопка.
- Уверенность — слайдер % (сохраняем в нашу шкалу 1–5, тик на каждые 20%).
- Reasoning-поле прямо в карточке с человеческой подписью.
- Ошибки хода — строкой в ленте с Retry (событие turn_error + повтор запроса).
- Thinking модели — сворачиваемый блок, если транспорт принёс reasoning.
- Стоимость в футере — при заданном прайсе модели, с пометкой источника; без прайса — «–».
- Background agents — панель живых фоновых задач с стоимостью и остановкой.
- Предпросмотр графа в уроке (правый край) — отложенная мелочь: своя интерпретация позже.

## Решения пользователя (2026-12-11)
- FSRS-**7** (не 6): порт опубликованной реализации, дефолтные веса фиксировать тестами;
  D-011 (свой планировщик) отменяется в пользу переносимого, проверенного эталонными
  таблицами.
- Диктовка (Dictate) временно не делается: внешнее приложение.
- Все прочие интеграции референса — экраны + точки подключения; live-проверка по ключам.

## Реализовано 2026-12-11 (главные экраны 18/19)
- Вероятность — слайдер 0–100% с маппингом в шкалу 1–5 (confidenceLevel), «не указывать» = 0.
- «Не знаю» — пунктирный вариант (btn-unknown), рядом с «Пропустить».
- Thinking — событие thinking от reasoning_content эндпоинта; в ленте свёрнутый блок,
  подряд идущие складываются в один; в контекст модели не возвращается (тест).
- Ошибка хода — строка в ленте с кнопкой «Повторить», не баннер.
- Стоимость — «–» до появления прайса моделей (shortcut помечен в коде).

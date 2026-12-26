# PROJECT_MEMORY — learntogether

> Контекст для продолжения в новой сессии. Факты — только проверенные
> инструментом; допущения помечены «допущение».

## Что это

- `learntogether` 0.1.11 — AI-репетитор локально: измеряет понимание,
  строит план и карту знаний, ведёт уроки через предсказания и проверки.
  TS/pnpm-монолит, Node ≥22.18.
- Слои: `apps/ui` (React, экраны: Lesson, Graph, Plans, Chains, Decks,
  Reviews, Sheet, Boundary, Palette, Providers), `apps/desktop`,
  `packages/{data,domain,models,server}`.
- Пользователь: один обучающийся (локальное приложение), учитель — агент
  через настроенного провайдера модели (`.env`).

## Команды (проверены)

- `make run` — API + собранный UI на :8789 (один процесс).
- `make ui` — собрать UI в `apps/ui/dist`.
- `make check` — линт, слои, i18n, типы, тесты.
- `pnpm verify` — то же через pnpm-скрипты (lint, layers, i18n, typecheck,
  test). Последний прогон 2026-12-22: 298/298 ✓.
- `make probe-*` — живые пробы экранов (многие требуют `make ui` и/или
  настроенную модель в `.env`).

## Референс — learnharness

- Скриншоты: `.orca/drops/` — 46 jpg от 2026-12-06 (один проверен:
  тёмный экран урока, PREDICTION/CHECK-карточки, «Your thinking»,
  «Agent's thinking»; есть дубли по md5).
- Клон источника: `~/.pi/agent/web-search/github-clones/amosblomqvist__learnharness`
  (Next.js). Его `skills/learnharness/references/` — только
  `data-format.md`, UI-референсов там нет.
- Живого learnharness для сравнения нет (допущение: сравниваем только
  со скриншотами и исходниками клона).

## Текущее состояние (2026-12-22)

- HEAD: `053f392` «Панель вопроса сворачивается; идентификаторы — в
  backticks» (сделано после `pnpm verify` 298/298).
- В рабочем дереве — 75 удалений (DESIGN.md, PLAN.md, README.md,
  polish/, ui-test/, ui-review/*/fonts.json и др.). Пользователь:
  **не восстанавливать**. Правок кода незакоммиченных нет.
- Документов `AGENTS.md`, `roadmap.md` раньше не было; `DESIGN.md`,
  `PLAN.md`, `README.md` существуют только в HEAD (удалены на диске).

## Цель (согласована устно, детали — в roadmap.md)

Довести проект (дизайн, функционал, UX) до референсов learnharness
блок за блоком: замер «до» (ui-review) → 2–3 варианта → согласование →
один раунд → перемер и сравнение. Поведение, семантика и доступность
не регрессируют; побочная поломка — откат раунда целиком.

## Инвентарь референсов (этап 0, 2026-12-22)

46 jpg в `.orca/drops/` (`.gitignore` там содержит `*`), 4 дубли по md5 →
42 уникальных. Все просмотрены по контактным листам `.tmp/refs/`.

- **Урок (большинство, ~28):** PREDICTION/CHECK-карточки с вариантами,
  полосой уверенности и вердиктом CORRECT/INCORRECT; блоки
  «YOUR THINKING» / «AGENT'S THINKING»; composer «Ask, answer, or steer
  the lesson…»; sidebar сессий; выбор модели (dropdown с тарифами);
  вкладки TEACH/PRACTICE; установка цели «What should you be able to
  derive or explain by the end?»; вопрос принятия плана.
- **Карта знаний (~10):** полноэкранный цветной граф со свечением
  кластеров, зум, правая панель физики (слайдеры), поиск узлов,
  нижняя строка «What do you want to learn?» + TEACH/PRACTICE.
- **План-дерево (~3):** вертикальная схема зависимостей (LLMs), список
  цепочек со стрелками и датами.
- **Демо (~2):** интерактивная 3D-поверхность градиентного спуска;
  SGD-демо — генерируемые визуализации внутри урока.
- **Прочее (~2):** постер «VI. THE MODEL» (teaching→graph→practice —
  не UI, концепт); 22.24.45 — скриншот внутри скриншота, утечка пути
  `/Users/amos/…` (артефакт захвата, не референс).
- **Нет в референсах:** экран настроек, деки/повторения как отдельные
  экраны, мобильная вёрстка. Для них ориентир — только клон/код.

Сопоставление: урок → `Lesson.tsx`; карта → `Graph.tsx`; план-дерево →
`Plans.tsx`; цепочки → `Chains.tsx`; сессионный список → sidebar;
модель → `Providers.tsx`; демо → нет аналога в `apps/ui/src` (проверить).

## Исследование learnharness (2026-12-22, клон на 069a6a1)

### Демо (как устроено)

- Учитель вызывает job-инструмент `demo` (`src/agent/tools/jobs.ts`).
  Работает сабагент demo-builder (`src/agent/subagents/demo-builder.ts`):
  пишет однофайловый HTML (vanilla JS + Canvas/SVG), проверяет его в
  headless-Chromium через `run_demo` (ошибки консоли, `window.onerror`,
  упавшие запросы), чинит и пере-проверяет до PASSED. Непроверенное
  не отдаётся: `html: ""` + `notes: "FAILED: …"`.
- Результат — steer-сообщение в ленте, рендерится `DemoCard`
  (`components/artifacts/demo-card.tsx`): iframe `sandbox="allow-scripts"`
  (без `allow-same-origin`), `scrolling="no"`. В HTML автоматически
  инжектится мост: `ResizeObserver` → `demo-resize` (родитель подгоняет
  высоту), `window.onerror` → `demo-error` (чип ошибки + кнопка
  «Send to teacher» — цикл исправления).
- Реестр артефактов: `components/artifacts/index.ts` — по имени
  инструмента (`demo`, `visual`, `research`, `pdf`, `problem`, …).
- У нас: нет ни инструмента, ни сабагента, ни headless-проверки.
  Минимальная версия без сабагента: инструмент `demo` → модель отдаёт
  HTML в ходе → песочный iframe + мост (resize/error) → ошибка уходит
  учителю следующим ходом. Качество без headless-проверки слабее.

### Сайдбар, модель, цикл (как устроено)

- Сайдбар (`components/sidebar.tsx`, 1208 строк): inline-панель, не
  модалка; дерево папок сессий, поиск, активность, покрытие; состояние
  в localStorage, автозакрытие при окне < 928px и авто-возврат при
  расширении. У нас: шторка поверх карты + список уроков, drawer.
- Выбор модели (`model-picker.tsx` + `model-picker-pill.tsx`): пилюля
  в шапке, тиеры (Strong — дефолт новых сессий), поиск, горячая
  клавиша. У нас: `ModelPicker` в шапке урока и композере дома —
  механизм есть, отдельного расхождения не найдено.
- Цикл: фазы `probe → plan → teach` (`Phase3`), в ленте — пунктирные
  разделители фаз (`phase-divider.tsx`), проб завершается карточкой
  `probe_done`; практика — пара `problem`/`conclude` + practice-dock.
  У нас фазы уже есть (start/probing/planned/teaching/held,
  права по фазе в `packages/domain/src/method.ts`), но события фаз
  в ленте скрыты (`feed.ts`: `phase` → `continue`), а практики —
  отдельные сессии kind=practice + пининг цепочек.

### Детали реализации (проверено по коду, 2026-12-22)

**Демо — конвейер, а не карточка:**
1. Учитель вызывает job-инструмент `demo` (`src/agent/tools/jobs.ts`):
   схема `{title, brief}`. Выполнение server-side: создаётся job-запись
   (дедуп по toolCallId), раннер запускается fire-and-forget, инструмент
   отвечает ack **сразу** — ход учителя не заканчивается. Результат
   приходит позже как steer-сообщение, будит учителя новым ходом
   (`src/agent/subagents/runner.ts`, `deliver` через реестр сессий).
2. Раннер (`runner.ts`, 606 строк) гоняет demo-builder
   (`demo-builder.ts`, 257 строк) на отдельной роли модели: пишет
   однофайловый HTML, проверяет через `run_demo` — headless-браузер
   (`headless.ts`, 689 строк: puppeteer-core поверх браузера приложения
   или системного Chrome/Chromium, ничего не скачивается), чинит до
   PASSED. `write_demo`/`run_demo` — его два инструмента.
3. UI: `artifactRenderers` по имени инструмента; `DemoCard` — пока
   input-available, только статус; готовая демка — steer-сообщение →
   `DemoOutputCard` → iframe `sandbox="allow-scripts"`, `scrolling="no"`,
   мост resize/error инжектится в HTML (`buildDemoSrcDoc`).

**Фазы — вывод из транскрипта, не состояние:** `src/core/phases.ts`:
`probe` → `plan` (успешный `probe_done`) → `teach` (первый вопрос,
помеченный узлом). `PhaseChip` в шапке + пунктирный `PhaseDivider` в
ленте. У нас фазы — явное состояние сервера (`lesson.phase`), события
фаз в ленте выбрасываются.

**Сайдбар:** inline-панель (не модалка), дерево папок, поиск,
активность, покрытие; `localStorage` (`lh:sidebar-open`); автозакрытие
при окне < 928px с авто-возвратом при расширении (ручное закрытие
не восстанавливается).

**Модель:** пилюля-триггер (`model-picker-pill.tsx`), каталог с
stale-while-revalidate (`model-catalog.ts`), слоты по тиерам
(Strong — дефолт новых сессий), уровни thinking, хоткей
`lh:kbd-open-model-picker`.

### Переносено (2026-12-22)

- Фазы-швы в ленте: `feed.ts` отдаёт события `phase` как разделители
  (коммит f65f64b).
- Демо-минимум: инструмент `demo` (capability `demo.build`, только
  teaching, HTML ≤ 200 000 символов, событие `demo`), `DemoCard` в
  `Lesson.tsx`: iframe `sandbox="allow-scripts"`, мост resize (по
  `body.scrollHeight`) и error → черновик в композер (коммит 9a2bbb5).
  Без сабагента/headless — качество держит только цикл исправления.
- Drawer запоминает закрытие на главной поверхности (`lth.drawer`,
  коммит 30b57d3). Выбор модели — уже паритет, не менялся.

### Сверка цикла Measure→Plan→Teach→Practice (2026-12-22)

По `docs/teaching-methodology.md` референса и нашим брифам фаз
(`teacherBriefing` в `packages/server/src/teach.ts`):

- **Probe**: у нас aim_set (цель + ready_when) + серверный гейт
  PROBE_MIN=3 оценённых проб перед planned — паритет, гейт даже жёстче.
- **Plan**: plan_set «минимальное дерево от держимого до цели» — паритет.
- **Teach**: у нас predict → explain → understand на шаг с тегом
  plan_node — тот же ритм, что «check после каждого шага» в §9.
- **Practice**: attempt-first, reference после ответа — паритет с
  problem/conclude.
- **Held**: критерий «цель ощущается очевидной истиной» — дословно
  в брифинге held.
- **Research** (логистика): job `research` есть.

Осознанные расхождения (не чиним вслепую):
- Заголовок карточки «ШАГ ПУТИ: …» подсвечивает узел плана в ленте;
  §10.4 референса запрещает утечку разрешения плана в урок. У нас это
  навигация, у референса — когнитивная гигиена. Требует решения,
  а не раунда.
- Демо без headless-проверки (см. выше).

Перенос завершён (2026-12-22): чип «ШАГ ПУТИ» убран из карточек и
заглушки дока (`de44b1d`). Демо — как в референсе (`34c0f64`):
инструмент `demo` ставит job `{title, brief}`, drain-цикл строит
HTML отдельной ролью (`packages/server/src/demo.ts`), headless-
Chromium (playwright) проверяет до 3 попыток с фидбеком об ошибках;
в урок попадает только чистое демо. Провал — job failed, ученику
ничего не показывается.

Раунд графа 2026-12-22 (без коммита): повторно сверено с референсами и
исходниками LearnHarness. Существующий Canvas/D3-граф уже имел зум,
drag, поиск, hover, inspector узла и физические слайдеры; основное
расхождение было в иерархии chrome. Добавлена компактная command-bar
`Карта знаний / N узлов / Вписать всё`, кнопка возвращает камеру к
полной карте, а gear/tuning и NodePanel получили единый translucent
inspector-стиль в `looks-v2.css`. На 1440/768/375 проверено: без
горизонтального overflow, console/page errors отсутствуют; клик по
«Вписать всё» и открытие 15 controls работают. `pnpm verify`: 304/304.

Overlap audit 2026-12-22: сделана серия Playwright-скриншотов в
`ui-review/overlap-round-before/` и `ui-review/overlap-round-after/`
для 375/768/1024/1440, высот 600/900, а также состояний tuning,
drawer и NodePanel. Автоматический тест пересечений по DOM-rect нашёл
и исправил: command-bar↔capsule, legend↔composer из-за невидимой
высоты details, graph-tune↔весь chrome на узких ширинах, NodePanel↔
search/composer. После исправлений overlap для closed/tuning/node states
равен 0, `scrollWidth === viewport`, pageerror/console errors отсутствуют.
NodePanel теперь ограничен областью между верхним chrome и composer;
при открытых tuning/node inspector вторичный chrome скрывается.

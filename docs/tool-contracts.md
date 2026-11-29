# Контракты инструментов урока

Для каждого инструмента: что принимает, что возвращает, что записывает, что отвергает.
Возможность проверяется при исполнении (`tools.ts:executeTool`), а не на входе урока;
отказ — это данные, он возвращается модели в том же ходу и попадает в журнал
(`tool_call` с кодом отказа) — «отказ не спрятан».

Общее для всех:

- аргументы читаются по форме (`teach/args.ts`): тип, наличие, пустой список →
  `bad_args` с именем поля. «Достаточно ли пусто это содержимое» — вопрос правила,
  а не формы; у правила свой код, и модель получает именно его.
- `now` принимает вызывающий (тесты), в бою время берёт база.
- отказ не пишет ничего, кроме строки журнала.

### set_phase — фаза

- вход: `to` (одна из фаз), `reason` (не пустой)
- пишет: `phases.ts:transitionPhase`; при переходе — новые возможности урока
- ошибка: `no_capability` (нет `phase.write`), `phase_invalid`, `phase_reason_missing`,
  `phase_same`, `phase_backwards`, `phase_blocked` (путь не по стрелке или условие не
  выполнено — в подсказке называется, чего не хватило)
- тест: `tools.test.ts`, `phases.test.ts`

### probe_record — замер

- вход: `observations` — непустой список `{ sign, relation, note? }`, где `relation`
  из перечня `holds | partial | absent | confused` (перечень объявлен в схеме, значение
  вне его — `bad_args`)
- пишет: строку в `observation` и событие `probe` с числом записанных наблюдений
- ошибка: `no_capability` (в уроке её даёт фаза probing), `bad_args`,
  `observation_sign_missing`, `observation_relation_unknown` (правило репозитория —
  для тех, кто зовёт его мимо схемы)
- тест: `graph-tools.test.ts`, `observations.test.ts`

### goal_set — цель

- вход: `aim`, `readyWhen` — оба непустые
- пишет: цель урока (одну: повторный вызов заменяет текущую)
- ошибка: `no_capability`, `bad_args`, `goal_needs_ready_when`
  («критерий готовности» — правило, а не форма: текст может быть длинным и пустым по смыслу)
- тест: `tools.test.ts`

### plan_add — узел плана

- вход: `title`, `why`, `readyWhen`; `dependsOn` — список id план-узлов этого же урока;
  `depth` — целое не меньше нуля
- пишет: узел плана
- ошибка: `no_capability`, `bad_args`, `plan_needs_purpose`, `plan_node_unknown`
  (опора на узел, которого нет в плане этого урока)
- тест: `tools.test.ts`

### graph_lookup — чтение графа

- вход: `limit` (необязательно, целое от 1)
- читает: удержанные узлы человека; узлы с открытым противоречием не выдаются
  как удержанные (M-09)
- ошибка: `no_capability`, `bad_args`
- предел: `GRAPH_LOOKUP_LIMIT` (200 узлов) — заявлен в выдаче полем `cap`
- тест: `graph-tools.test.ts`

### node_record — узел знания

- вход: `text`; дальше либо `isRoot: true`, либо `dependsOn` из id узлов графа;
  `originStepId` необязателен — по умолчанию последний принятый шаг урока
- пишет: узел графа
- ошибка: `no_capability`, `bad_args`, `claim_needs_accepted_step` (принятого шага нет),
  `claim_duplicate_step` (шаг уже породил узел — M-08, держит и частичный уникальный
  индекс), `claim_needs_support` (не корень без опор), `claim_root_with_supports`
  (корень с опорами), `dependency_not_accepted` (узла-опоры нет в графе)
- тест: `graph-tools.test.ts`, `graph.test.ts`

### contradiction_open · contradiction_resolve — спорные узлы

- `contradiction_open`: вход `claimId`, `againstClaimId`, `evidence` (не пуст);
  ошибки `contradiction_needs_evidence`, `contradiction_same_claim`,
  `contradiction_claims_unknown`
- `contradiction_resolve`: вход `contradictionId`, `outcome` (`kept` | `replaced`);
  ошибки `contradiction_resolved_already`
- тест: `graph-tools.test.ts`, `graph.test.ts`

### step_open · check_ask · step_accept — шаг, проверка, приёмка

- `step_open`: вход `planNodeId` (обязателен — узел плана этого урока). Пишет шаг и событие
  `step_open`. Ошибки: `bad_args`, `step_needs_plan_node`
- `check_ask`: вход `kind` (`choice` | `explain`), `stem`, для choice — `options`
  (не менее двух) и `correct`, для explain — `reference`; шаг — `stepId` или текущий
  открытый. Пишет проверку, её варианты и событие `check_ask`. Правильный вариант и
  эталон в ответ ученику не попадают.
  Ошибки: `check_stem_missing`, `check_options_short`, `check_reference_missing`,
  `check_correct_range`, `check_open`, `step_closed`, `step_not_current`
- `step_accept`: вход `stepId` (или текущий открытый). Ошибки: `check_not_passed`,
  `self_explanation_missing` (нужен ответ ученика от трёх слов, M-11), `step_closed`.
  Принять шаг без пройденной проверки нельзя ни через инструмент, ни мимо него.
- тест: `tools.test.ts`, `steps.test.ts`, `lesson.test.ts`, `check.test.ts`

Инструмент не может записать ответ ученика: `recordAnswer` — вызов сервера на
действии человека, а не вызов модели (в тесте он виден прямо).

## Ход учителя: стрим и остановка

Ход — не инструмент, но контракт тот же: что принимает, что пишет, что отвергает.

- `POST /sessions/:id/turn` без `Accept: text/event-stream` — как раньше: один JSON
  целиком (`{ turn: { text, calls, usage, stopped, limit, … } }`).
- `POST …/turn` с `Accept: text/event-stream` — SSE: кадры `delta` (текст дорастает),
  `tool` (`name`, `ok`, `code` — отказ инструмента едет событием, а не молчанием),
  `done` (итог хода) либо `error` (`teacher_failed`, текст сервера дословно).

**Обрыв = остановка, а не потеря.** Закрытие соединения клиентом (кнопка «стоп»,
закрытая вкладка) прерывает вызов модели; решение о записанном принимают события урока:

- куски текста, дошедшие до обрыва, пишутся как обычная `teacher_text` — недосказанное
  не притворяется целой репликой и не теряется;
- ход завершается событием `turn_stopped` (`reason: "stopped"`, `text_len`) — следующий
  ход читает его из транскрипта и видит, что учитель был остановлен, а не договорил.
  `text_len` — сколько ход фактически записал в ленту (не только дельты последнего
  запроса); при пустом дописываемом куске `teacher_text` не появляется повторно;
- вызовы инструмента, которые модель договорила к моменту стопа, НЕ исполняются:
  «стоп» обещает остановку. Каждый несостоявшийся вызов получает ответ
  `{ok:false, code:"turn_stopped"}` по образцу `limit_hit` — транскрипт остаётся
  целым, журнал чист, модель при желании повторит вызов следующим ходом.
  (Выбор между «останавливаем и вызовы» и «слова рвутся, начатые вызовы доходят» —
  в пользу первого: кнопка «стоп» не должна означать «частично отменено».)
- если оборвался сам поток модели (не воля ученика), дописанного куска нет — урок
  получает `error` с текстом сервера, а не половину ответа под видом целого.

Остановленный ход отличается от предела (`limit_hit`) и от целого ответа (`model_finished`):
три исхода — `model_finished`, `limit`, `stopped` — читаются из `done.stopped` и из ленты.

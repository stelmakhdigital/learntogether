# AGENTS.md — learntogether

Проверенные факты о проекте (проверять перед опорой, не доверять слепо).

## Запуск и проверка

- `make run` — API + собранный UI на :8789.
- `make ui` — сборка UI в `apps/ui/dist`.
- `make check` / `pnpm verify` — линт, слои, i18n, типы, тесты.
  Последний прогон: 298/298 ✓ (2026-12-22).
- `make probe-*` — живые пробы; часть требует `make ui` и настроенную
  модель в `.env`.

## Структура

- `apps/ui/src` — экраны: Lesson, Graph, Plans, Chains, Decks, Reviews,
  Sheet, Boundary, Palette, Providers; `i18n.ts`, `MathText.tsx`.
- `packages/{data,domain,models,server}` — данные, домен, модели, сервер.
- Референс learnharness: `.orca/drops/` (46 скриншотов) и клон
  `~/.pi/agent/web-search/github-clones/amosblomqvist__learnharness`.

## Состояние рабочего дерева

- 75 удалений (DESIGN.md, PLAN.md, README.md, polish/, ui-test/…) —
  пользователь распорядился не восстанавливать.
- Коммитить ТОЛЬКО точечно по списку файлов (`git add <файлы>`);
  `git add -A` подтянет 75 удалений в коммит.
- Контекст: `PROJECT_MEMORY.md`; этапы: `roadmap.md`.

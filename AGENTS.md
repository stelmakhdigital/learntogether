# AGENTS.md — learntogether

Проверенные факты о проекте (проверять перед опорой, не доверять слепо).

## Запуск и проверка

- `make run` — API + собранный UI на :8789.
- `make ui` — сборка UI в `apps/ui/dist`.
- `make check` / `pnpm verify` — линт, слои, i18n, типы, тесты.
  Последний прогон: 349/349 ✓ (2026-12-26).
- `make probe-*` — живые пробы; часть требует `make ui` и настроенную
  модель в `.env`. ВНИМАНИЕ: каталог `ui-test/` удалён (коммит 20b4190),
  все 22 ссылки целей Makefile ведут в несуществующие файлы — пробы упадут.

## Структура

- `apps/ui/src` — экраны: Lesson, Graph, Plans, Chains, Decks, Reviews,
  Sheet, Boundary, Palette, Providers; `i18n.ts`, `MathText.tsx`.
- `packages/{data,domain,models,server}` — данные, домен, модели, сервер.
- Референс learnharness: `.orca/drops/` (46 скриншотов) и клон
  `~/.pi/agent/web-search/github-clones/amosblomqvist__learnharness`.

## Состояние рабочего дерева

- Дерево чистое: удаления (DESIGN.md, PLAN.md, README.md, polish/, ui-test/)
  зафиксированы коммитом 20b4190 от 2026-12-26, восстанавливать не нужно.
- Правки рендера ленты (схемы, списки) — отдельный коммит 87e6e4e; проверять
  их через `node --test apps/ui/test/math.test.ts apps/ui/test/diagram.test.ts`.
- Контекст: `PROJECT_MEMORY.md`; этапы: `roadmap.md`.

## Git: push с этого хоста

- SSH-ключ `~/.ssh/id_ed25519` НА аккаунте (проверка:
  `curl -sS https://github.com/stelmakhdigital.keys` — blob должен совпасть с
  локальным `.pub`; живой тест: `ssh -T git@github.com` печатает «Hi <user>!»).
- Приватный ключ под паролем, а агент пуст (`ssh-add -l`). Неинтерактивная
  сессия спросить пароль не может, и GitHub отвечает
  `Permission denied (publickey)` уже ПОСЛЕ `Server accepts key` — это не
  «ключ не добавлен», а «ключ не удалось подписать».
- Один раз в своём терминале: `ssh-add ~/.ssh/id_ed25519` — после этого
  `git push` по SSH работает. Либо без пароля: `git push
  https://github.com/stelmakhdigital/learntogether.git master:master`
  (токен `gh`, scope repo; remote при этом остаётся SSH).

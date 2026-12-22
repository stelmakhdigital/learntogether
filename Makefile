# learntogether — чем запускать и чем проверять.
# Цель = команда; `make` без аргумента печатает список.
# Перебивается на ходу: make run PORT=8900 DB=.tmp/proba.db, make probe-graph NODES=400

# PORT   — API-сервер; vite (4200) и preview (4400) проксируют на него /v1
# DB     — та же база, что берёт окно десктопа
# UI     — собранный интерфейс; без него сервер отдаёт один API, а / — 404
# NODES  — размер фикстуры для проб тяжёлой карты
PORT  ?= 8789
DB    ?= data/app.db
UI    ?= apps/ui/dist
NODES ?= 250
DEV   = node --experimental-strip-types packages/server/src/dev.ts

.DEFAULT_GOAL := help
.PHONY: help preflight run api web ui check probe-keys probe-graph probe-clock probe-chrome probe-scale probe-method-live probe-select probe-composer probe-design probe-dock probe-type probe-frontier probe-tree probe-map-frontier probe-pkg desktop smoke pkg ports clean

help: ## список целей
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_.-]+:.*## /{printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

## ── запустить ────────────────────────────────────────────────────────────────

preflight:
	@test -f $(UI)/index.html || { \
	  echo "нет $(UI) — сервер поднимется и будет отдавать 404 на /"; \
	  echo "сделай make ui, или работай через make api + make web"; exit 1; }

run: preflight ## API и собранный интерфейс на :8789 — один процесс, как в пакете
	LTH_DB=$(DB) LTH_PORT=$(PORT) LTH_UI_DIST=$(UI) $(DEV)

api: ## только API на :8789; рядом нужен make web
	LTH_DB=$(DB) LTH_PORT=$(PORT) $(DEV)

web: ## интерфейсы с горячей заменой на :4200 (жжёт /v1 на :8789)
	cd apps/ui && pnpm dev

ui: ## собрать интерфейс в apps/ui/dist
	pnpm --filter @lth/ui build

## ── проверить ────────────────────────────────────────────────────────────────

check: ## линт, слои, i18n, типы, тесты
	pnpm verify

## ── прогоны на живом окне (ui-test/) ─────────────────────────────────────────

probe-keys: preflight ## живой урок настоящей моделью с клавиатуры (нужен .env с моделью)
	@mkdir -p .tmp
	LTH_DB=.tmp/keys-live.db LTH_PORT=8899 LTH_UI_DIST=$(UI) $(DEV) & s=$$!; \
	trap 'kill $$s 2>/dev/null' EXIT; sleep 7; \
	BASE=http://127.0.0.1:8899 DB=.tmp/keys-live.db node ui-test/2026-12-10b/keys-live.mjs

probe-graph: preflight ## кадры, сферы и наложение территорий на 250 узлах (NODES=…)
	@mkdir -p .tmp
	NODES=$(NODES) node --experimental-strip-types ui-test/2026-12-10b/big-graph.mjs

probe-clock: preflight ## часы входа карты: запрос, первый кадр, симуляция, тишина
	@mkdir -p .tmp
	node --experimental-strip-types ui-test/2026-12-10b/layout-clock.mjs

probe-chrome: preflight ## каждый элемент хрома карты принимает клик сам на себя
	@mkdir -p .tmp
	LTH_DB=.tmp/chrome-hit.db LTH_PORT=8893 LTH_UI_DIST=$(UI) $(DEV) & s=$$!; \
	trap 'kill $$s 2>/dev/null' EXIT; sleep 7; \
	BASE=http://127.0.0.1:8893 node ui-test/2026-12-10b/chrome-hit.mjs

probe-composer: preflight ## открытая проверка сворачивает композёр в значок и обратно (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/composer-fold.mjs

probe-type: preflight ## лесенка кеглей и нижняя граница 12px в ленте урока
	@mkdir -p .tmp
	node ui-test/2026-12-10b/type-scale.mjs

probe-dock: preflight ## панель ответа пристегнута к полю ввода (открытый чек)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/answer-dock.mjs

probe-frontier: preflight ## граница понимания: пробы с вердиктами и пунктир на первом проломе (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/frontier.mjs

probe-tree: preflight ## дерево пути: связи попадают в узлы, состояния читаются текстом (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/plan-tree.mjs

probe-map-frontier: preflight ## граница понимания на карте: тусклое поле и кольцо спотыкания меряются пикселями (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/map-frontier.mjs

probe-method-live: preflight ## живая модель идёт методом: 3 проба до пути, предсказание раньше пониманий (нужен настроенный провайдер)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/method-live.mjs

probe-settings: preflight ## экран настроек: панель, кегль текстов и control'ов, переносы, скролл (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/settings-screen.mjs

probe-focus: preflight ## клавиатура ответа: radiogroup, один Tab на список, стрелки выбирают, обход без обрывов (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/focus-keyboard.mjs

probe-flat: preflight ## плоская карта: свет, тона областей, читаемость подписей (нужен make ui)
	@mkdir -p .tmp
	TAG=$${TAG:-flat} node ui-test/2026-12-10b/flat-map.mjs

probe-flat-pkg: preflight ## flat-карта ВНУТРИ собранного окна (нужен make pkg)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/package-flat.mjs

probe-drag-cost: preflight ## где кадр перетаскивания ест время (профиль процессора + счётчик стилей)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/drag-cost.mjs

probe-sweep: preflight ## перебор параметров раскладки против наложения областей (оффлайн, без браузера)
	@mkdir -p .tmp
	node --experimental-strip-types ui-test/2026-12-10b/layout-sweep.mjs

probe-tabfocus: preflight ## Tab до вкладки настроек: кольцо фокуса вместо системной рамки, индикатор активной не тонет
	node ui-test/2026-12-10b/tab-focus.mjs

probe-field: preflight ## кадр карты с включёнными территориями + сколько поля на холсте
	@mkdir -p .tmp
	node ui-test/2026-12-10b/field-shot.mjs

probe-design: preflight ## фидбек по хрому: проценты, шапка листа, значок композера, ширина меню
	@mkdir -p .tmp
	node ui-test/2026-12-10b/design-pass.mjs

probe-select: preflight ## список выбора раскрывается в стилях приложения (нужен make ui)
	@mkdir -p .tmp
	node ui-test/2026-12-10b/select-popup.mjs

probe-pkg: ## схема mermaid в собранном пакете (нужен make pkg)
	node ui-test/2026-12-10b/package-mermaid.mjs

## ── десктоп ──────────────────────────────────────────────────────────────────

desktop: ## окно из исходников (сервер внутри окна, токен заводится сам)
	pnpm --filter @lth/desktop start

smoke: ## окно под xvfb: сервер поднят, интерфейс отдан, запрос проходит
	pnpm --filter @lth/desktop smoke

pkg: ## пакет Linux: бандл сервера + AppImage в apps/desktop/release/
	pnpm --filter @lth/desktop dist:linux

## ── хозяйство ────────────────────────────────────────────────────────────────

ports: ## кто сидит на девских и пробных портах (и что снять, если висит старое окно)
	@busy=0; for p in 4200 4400 8789 8891 8892 8893 8894 8899; do \
	  line=$$(ss -lptnH "sport = :$$p" 2>/dev/null); \
	  if [ -n "$$line" ]; then busy=1; echo "  :$$p  $$line"; fi; \
	done; if [ $$busy = 0 ]; then echo "  порты свободны"; fi

clean: ## снять собранный интерфейс и временные базы проб (пакет и база не трогает)
	rm -rf apps/ui/dist .tmp

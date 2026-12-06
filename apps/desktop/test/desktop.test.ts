import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The package contract is checked from the files that make it: what the shell
// is allowed to do, and what must be inside the archive. Running a real
// AppImage belongs to the smoke scripts and to CI; lying here is cheaper.
const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..", "..", "..");
const desktop = join(root, "apps", "desktop");
const pkg = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")) as {
  /** Absent on purpose: the release build stamps it (extraMetadata), so a
   * second copy of the number in the tree is the bug, not the missing field. */
  version?: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  build: {
    files: string[];
    asarUnpack: string[];
    extraResources: { from: string; to: string }[];
    linux: { target: string[] };
    deb?: Record<string, string>;
    win: { target: { target: string }[] };
    mac: { target: { target: string }[] };
  };
};
const main = readFileSync(join(desktop, "src", "main.mjs"), "utf8");
const resources = pkg.build.extraResources.map((r) => r.to);

test("updates happen only when a human asks: no updater, no self-start", () => {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(deps["electron-updater"], undefined, "автообновление не приездает само — пакета updater нет");
  for (const forbidden of ["autoUpdater", "checkForUpdates", "autoLaunch", "setLoginItemItems", "loginItem"]) {
    assert.ok(!main.includes(forbidden), `${forbidden}: шелл не имеет права ни обновляться, ни себя поднимать`);
  }
});

test("the window never leaves loopback, and only http(s) reaches the OS", () => {
  // The loaded URL carries the access token; a navigation away from loopback
  // would hand it to a remote host, and a non-http scheme hands the OS a URI
  // the app never meant to open.
  assert.match(main, /will-navigate/, "навигация окна должна перехватываться");
  assert.match(main, /event\.preventDefault\(\)/, "уход с loopback отклоняется");
  const openings = main.split("\n").filter((line) => line.includes("shell.openExternal"));
  assert.ok(openings.length >= 1, "ссылки всё же уходят в браузер системы");
  for (const line of openings) {
    assert.match(line, /\^https\?:/, `открытие без проверки схемы: ${line.trim()}`);
  }
});

test("the package carries the server, its migrations, the ui and the native driver", () => {
  assert.ok(resources.includes("server/server.mjs"), "сервер внутри пакета, а не скачивается");
  assert.ok(resources.includes("migrations"), "миграции внутри пакета — иначе первая запуска убьёт базу");
  assert.ok(resources.includes("ui"), "интерфейс внутри пакета");
  assert.ok(
    pkg.build.asarUnpack.some((pattern) => pattern.includes("better-sqlite3")),
    "нативный драйвер не живёт в asar — иначе require падает на чужой машине",
  );
});

test("every platform named in the roadmap has a target", () => {
  assert.deepEqual(pkg.build.linux.target.filter((t) => ["AppImage", "deb"].includes(t)).sort(), ["AppImage", "deb"]);
  assert.ok(pkg.build.deb !== undefined, "deb оформлен как пакет, а не как AppImage в архиве");
  assert.ok(pkg.build.win.target.some((t) => t.target === "nsis"));
  assert.ok(pkg.build.mac.target.some((t) => t.target === "dmg"));
});

test("the serif voice ships in the package instead of hoping the reader has Georgia", () => {
  const css = readFileSync(join(root, "apps", "ui", "src", "modern.css"), "utf8");
  assert.match(css, /@fontsource\/source-serif-4\/(latin|cyrillic)-(400|600)\.css/, "голос темы привезён");
  assert.match(css, /--font-display: "Source Serif 4"/, "и стоит первым в стеке");
  const ui = readFileSync(join(root, "apps", "ui", "package.json"), "utf8");
  assert.match(ui, /@fontsource\/source-serif-4/, "он заявлен зависимостью, а не лежит рядом руками");
});

test("the release pipeline cannot ship a stale interface or leave the repo on the wrong ABI", () => {
  const pipeline = readFileSync(join(root, "scripts", "dist.mjs"), "utf8");
  assert.match(pipeline, /@lth\/ui["',\s]+build/, "интерфейс собирается в составе сборки, а не берётся с диска");
  assert.match(pipeline, /finally[\s\S]*sqlite-abi\.mjs[\s\S]*"node"/, "драйвер возвращается на ABI node даже при падении");
  for (const target of ["linux", "win", "mac"]) {
    assert.equal(pkg.scripts[`dist:${target}`], `node ../../scripts/dist.mjs --${target}`, `${target} идёт через один конвейер`);
  }
});

test("the release script calls the package manager the way Windows can hear", () => {
  // На Windows `pnpm` и всё в `.bin` — .cmd-обёртки: spawn без оболочки их не
  // видит, и релиз умирал как `spawnSync pnpm ENOENT` ровно тогда, когда на
  // Linux тот же скрипт уже упаковал приложение.
  const pipeline = readFileSync(join(root, "scripts", "dist.mjs"), "utf8");
  assert.match(pipeline, /npm_execpath/, "pnpm вызывается через свой entry file, а не по имени");
  assert.doesNotMatch(pipeline, /run\("pnpm"/, "голого `pnpm` в spawn нет");
  assert.match(pipeline, /"exec", "electron-builder"/, "билдер находится тем же путём");
});

test("the app's number has one home, and the build is what stamps it", () => {
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string };
  assert.match(rootPkg.version ?? "", /^\d+\.\d+\.\d+$/, "номер живёт в корневом package.json и только там");
  assert.equal(pkg.version, undefined, "в пакете стола номера нет: его вставляет сборка");
  const pipeline = readFileSync(join(root, "scripts", "dist.mjs"), "utf8");
  assert.match(pipeline, /extraMetadata\.version=/, "артефакты и about-экран получают номер из одного места");
  assert.match(pipeline, /тег \$\{tag\} не совпадает/, "тег обязан совпасть с номером, иначе сборка падает");
  const bundle = readFileSync(join(root, "apps", "desktop", "scripts", "bundle-server.mjs"), "utf8");
  assert.match(bundle, /__APP_VERSION__[\s\S]*LTH_VERSION/, "сервер в бандле получает тот же номер, а не свою строку");
});

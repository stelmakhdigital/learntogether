// Проверка направлений импорта между пакетами. Правила метода не должны
// зависеть от базы и сети, поэтому зависимость разворачивается в одну сторону:
// domain <- data <- server -> models, интерфейс видит только domain.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] ?? fileURLToPath(new URL(".", import.meta.url)), process.argv[2] ? "" : "..");

const ALLOWED = {
  domain: [],
  data: ["domain"],
  models: ["domain"],
  server: ["domain", "data", "models"],
  ui: ["domain"],
  desktop: [],
};

const IMPORT = /(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.m?tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function importsOf(path) {
  const text = readFileSync(path, "utf8");
  const found = [];
  for (const match of text.matchAll(IMPORT)) {
    const spec = match[1] ?? match[2];
    if (spec) found.push(spec);
  }
  return found;
}

const failures = [];

for (const [pkg, allowed] of Object.entries(ALLOWED)) {
  const isApp = pkg === "ui" || pkg === "desktop";
  const base = join(root, isApp ? "apps" : "packages", pkg);
  let files = [];
  try {
    files = sources(base);
  } catch {
    continue;
  }
  for (const file of files) {
    const inTest = relative(root, file).split(posix.sep).includes("test");
    for (const spec of importsOf(file)) {
      const target = spec.match(/^@lth\/([a-z]+)$/)?.[1];
      if (target && target !== pkg && !inTest && !allowed.includes(target)) {
        failures.push(`${relative(root, file)}: импорт @lth/${target} разрешён только в [${allowed.join(", ") || "нет зависимостей"}]`);
      }
      if (spec.startsWith("..") && !inTest) {
        const escaped = resolve(file, "..", spec);
        if (!relative(root, escaped).startsWith(join(isApp ? "apps" : "packages", pkg))) {
          failures.push(`${relative(root, file)}: импорт за пределы пакета через "${spec}"`);
        }
      }
    }
  }
}

if (failures.length) {
  for (const line of failures) console.error(line);
  process.exit(1);
}

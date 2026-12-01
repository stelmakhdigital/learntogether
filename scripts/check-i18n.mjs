#!/usr/bin/env node
// Screen-string gate: a .tsx file must not carry user-visible text. Every
// screen string lives in the i18n dictionary; the component only names keys.
// The check is Cyrillic-in-source: our interface language is Russian, so any
// human word inside a component is a string that forgot its key.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (entry === "node_modules" || entry === "dist") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const failures = [];
let apps;
try {
  apps = readdirSync("apps");
} catch {
  apps = [];
}
for (const app of apps) {
  let files;
  try {
    files = walk(join("apps", app, "src"));
  } catch {
    continue;
  }
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    source.split("\n").forEach((line, index) => {
      const stripped = line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
      if (/[а-яёА-ЯЁ]/.test(stripped)) {
        failures.push(`${file}:${index + 1}: экранный текст внутри компонента — заведи ключ в словаре`);
      }
    });
  }
}

if (failures.length > 0) {
  console.error("Проверка экранных строк упала:");
  for (const line of failures) console.error("  " + line);
  process.exit(1);
}
console.log("Экранные строки живут в словаре");

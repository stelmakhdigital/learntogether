#!/usr/bin/env node
// Layer gate: imports between packages follow the map below; a forbidden import
// is a red CI, not a code-review comment. Rules are package prefixes, checked
// against import specifiers in every .ts source file.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// package -> packages it may import (besides its own files and node builtins).
const ALLOWED = {
  "packages/domain": [],
  "packages/data": ["packages/domain"],
  "packages/models": ["packages/domain"],
  "packages/server": ["packages/domain", "packages/data", "packages/models", "packages/plugins"],
  "packages/plugins": ["packages/domain", "packages/data"],
};

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (entry === "node_modules" || entry === "dist") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

const failures = [];
for (const pkg of Object.keys(ALLOWED)) {
  let files;
  try {
    files = walk(pkg);
  } catch {
    continue; // package not scaffolded yet
  }
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/from\s+"(@lth\/[a-z]+)"/g)) {
      const target = "packages/" + match[1].slice("@lth/".length);
      const own = target === pkg;
      if (!own && !ALLOWED[pkg].includes(target)) {
        failures.push(`${file}: импорт ${match[1]} — слой \`${pkg}\` не знает про \`${target}\``);
      }
    }
  }
}

if (failures.length > 0) {
  console.error("Проверка слоёв упала:");
  for (const line of failures) console.error("  " + line);
  process.exit(1);
}
console.log("Слои в порядке");

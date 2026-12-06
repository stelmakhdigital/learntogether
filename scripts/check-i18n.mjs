#!/usr/bin/env node
// Screen-string gate: no source file under apps/*/src may carry user-visible
// text. Every screen string lives in the i18n dictionary; the code only names
// keys. The check is Cyrillic-in-source: our interface language is Russian, so
// any human word outside the dictionary is a string that forgot its key.
// Why .ts too: a pure function in lib/ renders into the feed as surely as a
// component does, and «ход остановлен» lived there for months unnoticed.
// A line that carries real data (a title the server compares against) marks
// itself with `i18n-ignore` and is left alone.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Path tests are written against one separator and run on two: `join` gives
 * backslashes on Windows, and then the dictionary itself stopped being exempt —
 * the release job on Windows spent its whole log telling the learner's own
 * strings to «go define a key». Compare paths in one separator. */
const posix = (path) => path.split("\\").join("/");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (entry === "node_modules" || entry === "dist") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (isScreen(p)) out.push(p);
  }
  return out;
}

/** Screen files: components and the plain modules that render into them. Not
 * tests, not the dictionary that is allowed to hold words. */
function isScreen(path) {
  const file = posix(path);
  if (file.endsWith(".tsx")) return true;
  if (!file.endsWith(".ts")) return false;
  return !file.endsWith(".test.ts") && !file.endsWith("/i18n.ts");
}

/** Comments are prose, not screen text — and prose is where the rule would
 * otherwise drown in false positives. Block comments span lines, so the state
 * has to survive them. */
function codeLines(source) {
  const out = [];
  let inBlock = false;
  // CRLF first: `.` does not match \r, so on a Windows checkout the `// …`
  // stripper silently stopped stripping and every Russian comment in the tree
  // looked like screen text. The line endings belong to the checkout, not to us.
  for (const crlf of source.split("\n")) {
    const raw = crlf.replace(/\r$/, "");
    // The marker is read off the raw line: it lives in a comment, and comments
    // are the first thing we throw away.
    const ignore = /\bi18n-ignore\b/.test(raw);
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) {
        out.push({ code: "", ignore });
        continue;
      }
      inBlock = false;
      line = line.slice(end + 2);
    }
    let cut = line;
    // strip every /* … */ pair, and open a block if one stays unclosed
    for (;;) {
      const start = cut.indexOf("/*");
      if (start === -1) break;
      const end = cut.indexOf("*/", start + 2);
      if (end === -1) {
        inBlock = true;
        cut = cut.slice(0, start);
        break;
      }
      cut = cut.slice(0, start) + cut.slice(end + 2);
    }
    out.push({ code: cut.replace(/\/\/.*$/, ""), ignore });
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
    const lines = codeLines(readFileSync(file, "utf8"));
    lines.forEach(({ code, ignore }, index) => {
      if (ignore) return;
      if (/[а-яёА-ЯЁ]/.test(code)) {
        failures.push(`${file}:${index + 1}: экранный текст в исходнике — заведи ключ в словаре`);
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

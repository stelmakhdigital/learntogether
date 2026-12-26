// A key that nobody typed into the dictionary is not a translation gap — it is
// a screen line that renders as «?? key» and nobody notices until a learner
// reads it. The gate next door forbids text inside components; this one forbids
// names pointing at nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasKey } from "../src/i18n.ts";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/** The closed list lives on the server side of the wire (the UI must not import
 * the domain package — the layers check forbids it), so the names it must have
 * translations for are read from the source that declares them. */
function declaredParts(): string[] {
  const domain = readFileSync(fileURLToPath(new URL("../../../packages/domain/src/providers.ts", import.meta.url)), "utf8");
  const line = /export const OUTBOUND_PARTS = \[([^\]]*)\]/.exec(domain)?.[1] ?? "";
  return line.split(",").map((item) => item.trim().replace(/["']/g, "")).filter((item) => item !== "");
}

/** Key names the screen asks the dictionary for. A literal first argument is
 * the easy case; `t(busy ? "a.on" : "a.off")` names two keys just as loudly and
 * renders «?? key» just the same, so every call is read to its closing paren
 * and every dotted literal inside it is collected. Interpolated keys
 * (`check.purpose.${x}`) stay the family tests' business. */
function usedKeys(): { file: string; key: string }[] {
  const found: { file: string; key: string }[] = [];
  const keyShape = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
  for (const name of readdirSync(SRC)) {
    if (!/\.(ts|tsx)$/.test(name) || name === "i18n.ts" || name.endsWith(".test.ts")) continue;
    const source = readFileSync(join(SRC, name), "utf8");
    for (const call of source.matchAll(/\b(?:props\.)?t\(|\btranslate\(/g)) {
      const open = (call.index ?? 0) + call[0].length - 1;
      let depth = 0;
      let end = source.length;
      for (let i = open; i < source.length; i += 1) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      for (const literal of source.slice(open, end).matchAll(/"([^"]*)"/g)) {
        const key = literal[1] ?? "";
        if (keyShape.test(key)) found.push({ file: name, key });
      }
    }
  }
  return found;
}

test("every key the screen names exists in both languages", () => {
  const used = usedKeys();
  assert.ok(used.length > 100, `ключи найдены в исходниках (найдено ${used.length})`);
  for (const { file, key } of used) {
    assert.ok(hasKey("ru", key), `${file}: ключа «${key}» нет в русловарии`);
    assert.ok(hasKey("en", key), `${file}: ключа «${key}» нет в англо-словаре`);
  }
});

/** The outbound screen renders `outbound.part.${part}` for whatever the server
 * lists. A part without a name in both languages would show as «?? outbound…»
 * on the one screen whose whole job is to be legible. */
test("every request part has a name in both languages", () => {
  const parts = declaredParts();
  assert.ok(parts.length >= 5, "части запроса — закрытый список, и он найден в исходнике");
  assert.match(readFileSync(join(SRC, "Providers.tsx"), "utf8"), /outbound\.part\.\$\{/, "экран обязан именоваться по этому списку");
  for (const part of parts) {
    const key = `outbound.part.${part}`;
    assert.ok(hasKey("ru", key), `нет имени для «${part}» по-русски`);
    assert.ok(hasKey("en", key), `no name for «${part}» in English`);
  }
});

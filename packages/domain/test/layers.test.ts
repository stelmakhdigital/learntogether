import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../scripts/check-layers.mjs", import.meta.url));

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "layers-"));
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, source);
  }
  return root;
}

function gate(root: string): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

test("the layer gate falls on a forbidden import and passes on allowed ones", () => {
  // The forbidden specifier is joined at runtime: the real gate scans raw
  // sources, and the fixture must carry a real import without the test quoting it.
  const forbidden = "@lth/" + "data";
  const bad = tree({
    "packages/domain/src/index.ts": `import { openDb } from "${forbidden}";\nexport const x = openDb;\n`,
  });
  const badRun = gate(bad);
  assert.equal(badRun.status, 1, "domain -> data обязан ронять гейт");
  assert.match(badRun.output, /domain.*data/);

  const good = tree({
    "packages/domain/src/index.ts": `export const x = 1;\n`,
    "packages/data/src/db.ts": `import { newId } from "@lth/domain";\nexport const y = newId;\n`,
  });
  const goodRun = gate(good);
  assert.equal(goodRun.status, 0, goodRun.output);

  rmSync(bad, { recursive: true, force: true });
  rmSync(good, { recursive: true, force: true });
});

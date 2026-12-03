// One honest release pipeline: the ui is built, the server is bundled, the
// native driver is switched to Electron's ABI for the duration of the pack and
// ALWAYS back afterwards. Before this, `dist:*` packed whatever apps/ui/dist
// happened to hold (a fresh CI checkout ships no interface at all), and a
// failed build left better-sqlite3 on Electron's ABI — the repo's own tests
// break until someone notices the comment in package.json.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error("usage: dist.mjs --linux|--win|--mac [--dir]");
  process.exit(2);
}

const run = (command, args, cwd = ROOT) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: false, env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} → ${result.status}`);
};

const runBuilder = () => {
  // cwd = the desktop package: every relative path in its build config is
  // written against that directory, and cwd is how electron-builder finds them.
  const desktop = join(ROOT, "apps", "desktop");
  run(join(desktop, "node_modules", ".bin", "electron-builder"), targets, desktop);
};

try {
  run("pnpm", ["--filter", "@lth/ui", "build"]);
  run("pnpm", ["--filter", "@lth/desktop", "bundle"]);
  run("node", [join(ROOT, "scripts", "sqlite-abi.mjs"), "electron"]);
  runBuilder();
} finally {
  run("node", [join(ROOT, "scripts", "sqlite-abi.mjs"), "node"]);
}

// One honest release pipeline: the ui is built, the server is bundled, the
// native driver is switched to Electron's ABI for the duration of the pack and
// ALWAYS back afterwards. Before this, `dist:*` packed whatever apps/ui/dist
// happened to hold (a fresh CI checkout ships no interface at all), and a
// failed build left better-sqlite3 on Electron's ABI — the repo's own tests
// break until someone notices the comment in package.json.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error("usage: dist.mjs --linux|--win|--mac [--dir]");
  process.exit(2);
}

/** One number, one home: the version lives in the root package.json and every
 * artifact is stamped from there. A release whose file names and whose own
 * «version» disagree is the bug this whole function exists to prevent. */
const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`номер в package.json должен быть x.y.z, а он ${JSON.stringify(version)}`);
}
// On a tag push the tag is the promise; the number is the fact. They must match.
const tag = process.env.GITHUB_REF_NAME ?? "";
if (tag.startsWith("v") && tag !== `v${version}`) {
  throw new Error(`тег ${tag} не совпадает с package.json (v${version})`);
}

const run = (command, args, cwd = ROOT, extraEnv = {}) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: false, env: { ...process.env, ...extraEnv } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} → ${result.status}`);
};

const runBuilder = () => {
  // cwd = the desktop package: every relative path in its build config is
  // written against that directory, and cwd is how electron-builder finds them.
  const desktop = join(ROOT, "apps", "desktop");
  // extraMetadata writes the version into the packaged app's own package.json,
  // which is what artifact names (`${version}`) and the about screen read.
  run(join(desktop, "node_modules", ".bin", "electron-builder"), [...targets, `--config.extraMetadata.version=${version}`], desktop);
};

try {
  run("pnpm", ["--filter", "@lth/ui", "build"]);
  run("pnpm", ["--filter", "@lth/desktop", "bundle"], ROOT, { LTH_VERSION: version });
  run("node", [join(ROOT, "scripts", "sqlite-abi.mjs"), "electron"]);
  runBuilder();
} finally {
  run("node", [join(ROOT, "scripts", "sqlite-abi.mjs"), "node"]);
}

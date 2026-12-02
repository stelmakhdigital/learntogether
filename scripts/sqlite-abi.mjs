// better-sqlite3 carries ONE binary in the pnpm store; node and Electron need
// different ones. dist:linux puts the Electron one in before packing and puts
// the node one back after, so a build never leaves the repo undevelopable.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const mode = process.argv[2];
if (mode !== "node" && mode !== "electron") throw new Error("usage: sqlite-abi.mjs node|electron");

const dir = readdirSync(join(ROOT, "node_modules/.pnpm")).find((n) => n.startsWith("better-sqlite3@"));
if (!dir) throw new Error("better-sqlite3 not in the store");
const args = ["exec", "prebuild-install"];
if (mode === "electron") {
  const el = readdirSync(join(ROOT, "node_modules/.pnpm")).find((n) => n.startsWith("electron@"));
  if (!el) throw new Error("electron not in the store");
  const version = JSON.parse(
    readFileSync(join(ROOT, "node_modules/.pnpm", el, "node_modules/electron/package.json"), "utf8"),
  ).version;
  args.push("--runtime=electron", "--target=" + version, "--arch=x64");
}
// Inside a pnpm lifecycle `pnpm` may not be on PATH; npm_execpath names the
// real entry file, so run it with this node binary.
const shim = process.env.npm_execpath;
const [cmd, cmdArgs] =
  shim !== undefined && shim !== "" && shim.endsWith(".cjs") ? [process.execPath, [shim, ...args]] : ["pnpm", args];
execFileSync(cmd, cmdArgs, {
  cwd: join(ROOT, "node_modules/.pnpm", dir, "node_modules/better-sqlite3"),
  stdio: "inherit",
});
console.log(`better-sqlite3 switched to ${mode} ABI`);

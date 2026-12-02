// better-sqlite3 carries ONE binary in the pnpm store; node and Electron need
// different ones. dist:linux puts the Electron one in before packing and puts
// the node one back after, so a build never leaves the repo undevelopable.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2];
if (mode !== "node" && mode !== "electron") throw new Error("usage: sqlite-abi.mjs node|electron");

const dir = readdirSync("node_modules/.pnpm").find((n) => n.startsWith("better-sqlite3@"));
if (!dir) throw new Error("better-sqlite3 not in the store");
const args = ["exec", "prebuild-install"];
if (mode === "electron") {
  const el = readdirSync("node_modules/.pnpm").find((n) => n.startsWith("electron@"));
  if (!el) throw new Error("electron not in the store");
  const version = JSON.parse(
    readFileSync(join("node_modules/.pnpm", el, "node_modules/electron/package.json"), "utf8"),
  ).version;
  args.push("--runtime=electron", "--target=" + version, "--arch=x64");
}
execFileSync("pnpm", args, {
  cwd: join("node_modules/.pnpm", dir, "node_modules/better-sqlite3"),
  stdio: "inherit",
});
console.log(`better-sqlite3 switched to ${mode} ABI`);

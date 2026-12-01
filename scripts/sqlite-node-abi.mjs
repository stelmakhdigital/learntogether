// electron-builder swaps the store's better-sqlite3 binary for Electron's ABI;
// this puts the system-node one back so dev and tests keep working after a build.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = readdirSync("node_modules/.pnpm").find((n) => n.startsWith("better-sqlite3@"));
if (!dir) throw new Error("better-sqlite3 not in the store");
execFileSync("pnpm", ["exec", "prebuild-install"], {
  cwd: join("node_modules/.pnpm", dir, "node_modules/better-sqlite3"),
  stdio: "inherit",
});
console.log("better-sqlite3 back to node ABI");

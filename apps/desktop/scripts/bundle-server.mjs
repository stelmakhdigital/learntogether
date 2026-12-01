// One server file for the package: the desktop bundle ships server.mjs, and
// better-sqlite3 is loaded at runtime by absolute path (Electron unpacks the
// native module outside the asar; LTH_NODE_MODULES names the directory).
import { build } from "esbuild";

await build({
  entryPoints: ["../../packages/server/src/dev.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "dist/server.mjs",
  // Bundled CJS deps call require("node:..."); in an ESM output that needs a shim.
  banner: { js: 'import { createRequire as __lthCR } from "node:module"; const require = __lthCR(import.meta.url);' },
  logLevel: "warning",
  plugins: [
    {
      name: "runtime-native",
      setup(b) {
        b.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: "better-sqlite3", namespace: "runtime-native" }));
        b.onLoad({ filter: /.*/, namespace: "runtime-native" }, () => ({
          loader: "js",
          contents: `
import { createRequire as __cr } from "node:module";
const __req = __cr(import.meta.url);
const __dirs = (process.env.LTH_NODE_MODULES ?? "").split(",").filter(Boolean);
export default __req(__dirs.length > 0 ? __dirs[0] + "/better-sqlite3" : "better-sqlite3");
`,
        }));
      },
    },
  ],
});
console.log("bundled apps/desktop/dist/server.mjs");

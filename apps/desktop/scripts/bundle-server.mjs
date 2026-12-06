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
  // The release pipeline passes the app's number in; a bare `bundle` run says
  // it is a dev build rather than claiming a version it was never given.
  define: { __APP_VERSION__: JSON.stringify(process.env.LTH_VERSION ?? "0.0.0-dev") },
  // Bundled CJS deps call require("node:..."); in an ESM output that needs a shim.
  banner: { js: 'import { createRequire as __lthCR } from "node:module"; const require = __lthCR(import.meta.url);' },
  logLevel: "warning",
  plugins: [
    {
      // pdf-parse carries its own DOMMatrix detection; flattened into the
      // bundle it picks the browser path and dies on node. Load both heavy
      // runtime packages from unpacked node_modules at runtime instead.
      name: "runtime-native",
      setup(b) {
        b.onResolve({ filter: /^(better-sqlite3|pdf-parse)$/ }, (args) => ({ path: args.path, namespace: "runtime-native" }));
        b.onLoad({ filter: /.*/, namespace: "runtime-native" }, (args) => ({
          loader: "js",
          contents:
            args.path === "better-sqlite3"
              ? `
import { createRequire as __cr } from "node:module";
const __req = __cr(import.meta.url);
const __dirs = (process.env.LTH_NODE_MODULES ?? "").split(",").filter(Boolean);
const __load = (name) => {
  let last = null;
  for (const d of __dirs) {
    try {
      return __req(d + "/" + name);
    } catch (error) {
      last = error;
    }
  }
  if (last !== null) throw last;
  return __req(name);
};
const __m = __load("better-sqlite3");
export default __m.default ?? __m;
`
              : `
// pdf-parse is ESM-only in practice: its CJS entry drags the browser build of
// pdf.js and dies on DOMMatrix under Electron-as-node. Import the package's
// ESM entry by absolute file url; its own imports resolve inside the unpacked
// node_modules that sit next to it.
import { createRequire as __cr } from "node:module";
import { pathToFileURL as __url } from "node:url";
const __req = __cr(import.meta.url);
const __dirs = (process.env.LTH_NODE_MODULES ?? "").split(",").filter(Boolean);
const __esm = async (name) => {
  let last = null;
  for (const d of __dirs) {
    try {
      const pkg = __req(d + "/" + name + "/package.json");
      const dot = pkg.exports?.["."];
      const pick = (v) => (typeof v === "string" ? v : v ? v.import ?? v.default ?? v.require : null);
      const rel = typeof dot === "string" ? dot : pick(dot?.import) ?? pick(dot?.default) ?? pick(dot) ?? pkg.main;
      if (typeof rel !== "string") throw new Error("no entry: " + name);
      const clean = rel.startsWith("./") ? rel.slice(2) : rel;
      return await import(__url(d + "/" + name + "/" + clean).href);
    } catch (error) {
      last = error;
    }
  }
  if (last !== null) throw last;
  return import(name);
};
const __m = await __esm("pdf-parse");
export default __m;
export const PDFParse = __m.PDFParse ?? __m.default?.PDFParse;
`,
        }));
      },
    },
  ],
});
console.log("bundled apps/desktop/dist/server.mjs");

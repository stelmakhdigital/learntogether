// Desktop shell: the server runs as a child process, the window shows its URL.
// In dev that child is the system node (better-sqlite3 carries its ABI); in a
// package the child is this same Electron binary pretending to be node
// (ELECTRON_RUN_AS_NODE) running the bundle, native module unpacked from the asar.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, shell } from "electron";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const token = randomBytes(24).toString("base64url");
const port = Number(process.env.LTH_PORT ?? 8787);

// A marker on disk beats app.isPackaged: it holds no matter how the binary
// was launched — flags, scripts, or a bare double-click.
const resources = process.resourcesPath;
const packaged = existsSync(join(resources, "server", "server.mjs"));

const launch = packaged
  ? {
      command: process.execPath,
      args: [join(resources, "server", "server.mjs")],
      cwd: resources,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        LTH_MIGRATIONS: join(resources, "migrations"),
        LTH_UI_DIST: join(resources, "ui"),
        LTH_NODE_MODULES: join(resources, "app.asar.unpacked", "node_modules"),
      },
    }
  : {
      command: process.env.LTH_NODE ?? "node",
      args: [join(repoRoot, "packages/server/src/dev.ts")],
      cwd: repoRoot,
      env: { LTH_UI_DIST: join(repoRoot, "apps/ui/dist") },
    };

const server = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  env: {
    ...process.env,
    ...launch.env,
    LTH_PORT: String(port),
    LTH_TOKEN: token,
    LTH_DB: process.env.LTH_DB ?? join(app.getPath("userData"), "app.db"),
  },
  stdio: ["ignore", "pipe", "inherit"],
});

// The window opens only when the server says it is listening — no blank shell.
const ready = new Promise((resolveReady, rejectReady) => {
  let buffered = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    buffered += chunk;
    if (buffered.includes("LTH_READY")) resolveReady();
  });
  server.once("exit", (code) => rejectReady(new Error(`сервер умер до готовности (код ${code})`)));
  setTimeout(() => rejectReady(new Error("сервер не поднялся за 15 с")), 15_000).unref();
});

let window;
app.whenReady().then(async () => {
  try {
    await ready;
  } catch (error) {
    console.error(String(error?.message ?? error));
    app.exit(1);
    return;
  }
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#17181c",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  const local = `http://127.0.0.1:${port}`;
  await window.loadURL(`${local}/?token=${token}`);
  // The URL we load carries the access token. A renderer that navigates away
  // from loopback would hand that token to whoever owns the page it lands on,
  // so the window never leaves its own origin: http(s) links go to the OS
  // browser, every other scheme is refused outright (file:, mailto:, custom).
  window.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(local)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => server.kill("SIGTERM"));

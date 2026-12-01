// Desktop shell: the server runs as a child node process (better-sqlite3 is
// built for the system node ABI, not Electron's), the window shows its URL.
// Packaging (wave 7) replaces the dev paths and the node binary decision.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, shell } from "electron";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const token = randomBytes(24).toString("base64url");
const port = Number(process.env.LTH_PORT ?? 8787);

const server = spawn(
  process.env.LTH_NODE ?? "node",
  [join(repoRoot, "packages/server/src/dev.ts")],
  {
    cwd: repoRoot,
    env: {
      ...process.env,
      LTH_PORT: String(port),
      LTH_TOKEN: token,
      LTH_DB: process.env.LTH_DB ?? join(app.getPath("userData"), "app.db"),
      LTH_UI_DIST: process.env.LTH_UI_DIST ?? join(repoRoot, "apps/ui/dist"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);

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
  await window.loadURL(`http://127.0.0.1:${port}/?token=${token}`);
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => server.kill("SIGTERM"));

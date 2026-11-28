// Desktop shell: it owns the server process and the window. Nothing is served
// before the server says it is ready, and closing the window stops the server,
// so no background process is left behind with the lessons locked.
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron, { app, BrowserWindow, dialog, shell } from "electron";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, "../..");

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A real Node for the server child. Inside Electron process.execPath is the
 * Electron binary, which starts as an app instead of running our server.
 */
function nodeBinary() {
  return process.env.LTH_NODE ?? "node";
}

async function startServer(port, dataDir) {
  const child = spawn(nodeBinary(), [path.join(rootDir, "packages/server/src/main.ts")], {
    cwd: rootDir,
    env: {
      ...process.env,
      LTH_PORT: String(port),
      LTH_DATA_DIR: dataDir,
      LTH_UI_DIST: process.env.LTH_UI_DIST ?? path.join(rootDir, "apps/ui/dist"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let ready = null;
  const log = [];
  const wait = new Promise((resolve, reject) => {
    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      log.push(text);
      for (const line of text.split("\n")) {
        const match = line.match(/^LTH_READY url=(\S+) token=(\S+)/);
        if (match) ready = { url: match[1], token: match[2] };
      }
      if (ready) resolve(ready);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (chunk) => log.push(chunk.toString("utf8")));
    child.on("exit", (code) => {
      if (!ready) {
        reject(new Error(`сервер завершился, не успев открыться (код ${code}):\n${log.join("")}`));
      }
    });
    child.on("error", (error) => {
      reject(
        new Error(
          `не удалось запустить сервер (${error.code ?? ""}): ${nodeBinary()} должен быть в PATH или задан через LTH_NODE`,
        ),
      );
    });
    setTimeout(() => {
      if (!ready) reject(new Error(`сервер не открылся за 30 с:\n${log.join("")}`));
    }, 30_000).unref();
  });

  return { child, wait };
}

if (process.env.LTH_NO_SANDBOX === "1") {
  app.commandLine.appendSwitch("no-sandbox");
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let server = null;

  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) window.show();
  });

  async function open() {
    // LTH_DATA_DIR wins: a check run must not read the lessons of a real one.
    const dataDir = process.env.LTH_DATA_DIR?.trim() || path.join(app.getPath("userData"), "data");
    const port = await freePort();
    server = await startServer(port, dataDir);
    const { url } = await server.wait;

    const view = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 720,
      minHeight: 480,
      backgroundColor: "#141414",
      title: "Учимся вместе",
      autoHideMenuBar: true,
      webPreferences: { spellcheck: false },
    });

    // Anything not the app itself leaves the window.
    view.webContents.setWindowOpenHandler(({ url: target }) => {
      void shell.openExternal(target);
      return { action: "deny" };
    });

    view.on("closed", () => app.quit());
    await view.loadURL(url);
  }

  app
    .whenReady()
    .then(open)
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      // A modal dialog would hang a headless run forever, so the smoke check
      // gets the message on stderr instead.
      if (process.env.LTH_SMOKE_PORT) {
        console.error(`не запустилось: ${message}`);
      } else {
        dialog.showErrorBox("Учимся вместе не запустилось", message);
      }
      app.exit(1);
    });

  app.on("window-all-closed", () => app.quit());

  // The server holds the database open, so it must not outlive the shell by any
  // path — including a signal that skips before-quit.
  function stopServer() {
    server?.child.kill("SIGTERM");
    server = null;
  }
  app.on("before-quit", stopServer);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopServer();
      app.exit(0);
    });
  }
}

void electron;

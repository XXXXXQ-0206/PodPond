import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, Notification, shell, type IpcMainInvokeEvent } from "electron";
import { registerDeepSeek } from "./deepseek";
import { registerControlPlane } from "./control-plane";
import { registerMcpBridge } from "./mcp";
import { MAX_TRAY_LINE, parseTrayEvent } from "./tray-protocol";
const TRAY_STARTUP_TIMEOUT_MS = 8_000;
const TRAY_SHUTDOWN_TIMEOUT_MS = 1_500;
const DEVELOPMENT_ORIGIN = "http://127.0.0.1:5173";
const useDevelopmentServer = !app.isPackaged && process.argv.includes("--dev");
const appRoot = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "..");

let mainWindow: BrowserWindow | null = null;
let trayProcess: ChildProcessWithoutNullStreams | null = null;
let trayAvailable = false;
let isQuitting = false;
let trayStartupTimeout: NodeJS.Timeout | null = null;
let trayShutdownTimeout: NodeJS.Timeout | null = null;

app.setName("PodPond");
// The existing profile directory preserves encrypted keys and the single-instance lock.
if (!app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", path.join(app.getPath("appData"), "Super-AIOps"));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = "dark";
    Menu.setApplicationMenu(null);
    registerRendererBridge();
    const mcpRuntime = registerMcpBridge(isTrustedMainFrame);
    const relayModel = registerDeepSeek(isTrustedMainFrame, mcpRuntime);
    registerControlPlane(isTrustedMainFrame, relayModel, ({ title, body }) => {
      if (!Notification.isSupported()) return;
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) return;
      const notice = new Notification({ title, body });
      notice.on("click", () => showMainWindow());
      notice.show();
    }, useDevelopmentServer, mcpRuntime);
    startTraySidecar();
    createMainWindow();
  });
}

app.on("before-quit", (event) => {
  isQuitting = true;
  const child = trayProcess;
  if (child && child.exitCode === null && !child.killed) {
    event.preventDefault();
    if (!trayShutdownTimeout) requestTrayShutdown(child);
  }
});

app.on("window-all-closed", () => {
  // The window is hidden instead of closed while the tray process is healthy.
  // This is a fallback for platforms that close the native window independently.
  if (!trayAvailable) app.quit();
});

function isTrustedMainFrame(event: IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const contents = mainWindow.webContents;
  const frame = event.senderFrame;
  return !contents.isDestroyed() && event.sender === contents && frame !== null &&
    frame === contents.mainFrame &&
    isTrustedRendererUrl(frame.url, new URL(DEVELOPMENT_ORIGIN).origin, path.join(appRoot, "dist"));
}

function registerRendererBridge(): void {
  ipcMain.handle("podpond:get-runtime-info", (event) => {
    if (!isTrustedMainFrame(event)) throw new Error("此页面无法访问客户端状态。");
    return { platform: process.platform, trayAvailable };
  });

  ipcMain.handle("podpond:open-external", async (event, value: unknown) => {
    if (!isTrustedMainFrame(event) || typeof value !== "string") return { opened: false };

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return { opened: false };
    }

    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return { opened: false };
    }

    try {
      await shell.openExternal(url.href);
      return { opened: true };
    } catch {
      return { opened: false };
    }
  });
}

function createMainWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    backgroundColor: "#141414",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#282828", symbolColor: "#e3e3e3", height: 38 },
    title: app.name,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = window;
  configureNavigationPolicy(window);

  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });

  window.on("close", (event) => {
    if (isQuitting) return;

    if (trayAvailable && trayProcess && !trayProcess.killed) {
      event.preventDefault();
      window.hide();
      return;
    }

    // window-all-closed owns the exit path when the tray is unavailable.
  });

  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  if (useDevelopmentServer) {
    void window.loadURL(DEVELOPMENT_ORIGIN);
  } else {
    void window.loadFile(path.join(appRoot, "dist", "index.html"));
  }
}

function configureNavigationPolicy(window: BrowserWindow): void {
  const developmentOrigin = new URL(DEVELOPMENT_ORIGIN).origin;
  const packagedDistRoot = path.join(appRoot, "dist");

  window.webContents.on("will-navigate", (event, destination) => {
    if (isTrustedRendererUrl(destination, developmentOrigin, packagedDistRoot)) return;
    event.preventDefault();
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
}

function isTrustedRendererUrl(destination: string, developmentOrigin: string, packagedDistRoot: string): boolean {
  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    return false;
  }

  if (useDevelopmentServer) return url.origin === developmentOrigin && ["/", "/index.html"].includes(url.pathname);
  if (url.protocol !== "file:") return false;

  try {
    const destinationPath = path.resolve(fileURLToPath(url));
    return path.relative(path.join(packagedDistRoot, "index.html"), destinationPath) === "";
  } catch {
    return false;
  }
}

function startTraySidecar(): void {
  const cargoTarget = path.join(appRoot, "src-tauri", "target");
  const developmentBinary = path.join(cargoTarget, "debug", "podpond-tray.exe");
  const executablePath = app.isPackaged
    ? path.join(process.resourcesPath, "tray-sidecar.exe")
    : existsSync(developmentBinary) ? developmentBinary : path.join(cargoTarget, "release", "podpond-tray.exe");

  if (!existsSync(executablePath)) {
    console.error(`[desktop] Tauri tray sidecar was not found at ${executablePath}`);
    return;
  }

  try {
    const child = spawn(executablePath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    trayProcess = child;
    child.stdin.on("error", (error: Error) => {
      // A menu quit can close the child just before host.shutdown is written.
      if (!isQuitting) console.error("[desktop] Tray input closed", error.message);
    });

    let stdoutBuffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      if (stdoutBuffer.length > MAX_TRAY_LINE && !stdoutBuffer.includes("\n")) {
        console.error("[desktop] Discarding oversized tray protocol message");
        stdoutBuffer = "";
        child.kill();
        return;
      }

      let newlineIndex = stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line) handleTrayMessage(line, child);
        newlineIndex = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      console.error(`[tauri-tray] ${chunk.trimEnd()}`);
    });

    child.on("error", (error) => {
      if (trayProcess !== child) return;
      console.error(`[desktop] Tauri tray sidecar failed: ${error.message}`);
      markTrayUnavailable(child);
    });

    child.on("close", (code, signal) => {
      if (trayProcess !== child) return;
      trayProcess = null;
      trayAvailable = false;
      clearTrayStartupTimeout();
      clearTrayShutdownTimeout();

      if (isQuitting) {
        app.quit();
        return;
      }

      if (!isQuitting && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        mainWindow.show();
        mainWindow.focus();
      }

      if (!isQuitting) console.error(`[desktop] Tauri tray sidecar exited (code=${code}, signal=${signal})`);
    });

    trayStartupTimeout = setTimeout(() => {
      if (trayAvailable || trayProcess !== child) return;
      console.error("[desktop] Tauri tray sidecar did not become ready before timeout");
      child.kill();
      markTrayUnavailable(child);
    }, TRAY_STARTUP_TIMEOUT_MS);
  } catch (error) {
    console.error(`[desktop] Could not start Tauri tray sidecar: ${String(error)}`);
  }
}

function handleTrayMessage(line: string, child: ChildProcessWithoutNullStreams): void {
  if (line.length > MAX_TRAY_LINE) {
    console.error("[desktop] Discarding oversized tray protocol line");
    child.kill();
    return;
  }

  const event = parseTrayEvent(line);
  if (!event || isQuitting || trayProcess !== child) {
    return;
  }

  switch (event) {
    case "tray.ready":
      if (trayProcess !== child) return;
      trayAvailable = true;
      clearTrayStartupTimeout();
      break;
    case "tray.show":
      showMainWindow();
      break;
    case "tray.toggle":
      toggleMainWindow();
      break;
    case "tray.quit":
      isQuitting = true;
      app.quit();
      break;
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) {
    showMainWindow();
    return;
  }

  mainWindow.hide();
}

function requestTrayShutdown(child: ChildProcessWithoutNullStreams): void {
  try {
    child.stdin.end(`${JSON.stringify({ type: "host.shutdown" })}\n`);
  } catch (error) {
    console.error(`[desktop] Could not notify tray sidecar of shutdown: ${String(error)}`);
  }

  trayShutdownTimeout = setTimeout(() => {
    if (trayProcess === child && !child.killed) child.kill();
  }, TRAY_SHUTDOWN_TIMEOUT_MS);
}

function markTrayUnavailable(child: ChildProcessWithoutNullStreams): void {
  if (trayProcess !== child) return;
  trayAvailable = false;
  clearTrayStartupTimeout();
}

function clearTrayStartupTimeout(): void {
  if (!trayStartupTimeout) return;
  clearTimeout(trayStartupTimeout);
  trayStartupTimeout = null;
}

function clearTrayShutdownTimeout(): void {
  if (!trayShutdownTimeout) return;
  clearTimeout(trayShutdownTimeout);
  trayShutdownTimeout = null;
}

app.on("will-quit", () => {
  clearTrayStartupTimeout();
  clearTrayShutdownTimeout();
  if (trayProcess && !trayProcess.killed) trayProcess.kill();
});


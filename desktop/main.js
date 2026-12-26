"use strict";

const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const BACKEND_HOST = "127.0.0.1";
const BACKEND_PORT = 8000;
const BACKEND_HEALTH_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}/health`;
const WINDOW_BG = "#090c11";

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
});

let staticServer = null;
let staticOrigin = null;
let backendProcess = null;
let backendMode = null;
let mainWindow = null;
let isCleaningUp = false;

function getWebRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "web-out");
  }
  return path.join(__dirname, "..", "frontend", "out");
}

function getBackendDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "backend");
  }
  return path.join(__dirname, "..", "backend");
}

function getIconPath() {
  const filename = process.platform === "win32" ? "icon.ico" : "icon.png";
  const candidate = path.join(__dirname, "build", filename);
  return fs.existsSync(candidate) ? candidate : undefined;
}

function isSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function resolveStaticPath(rootDir, requestUrl) {
  const rawUrl = requestUrl || "/";
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("/")) {
    return { error: 400 };
  }

  let pathname;
  try {
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    if (parsed.origin !== "http://127.0.0.1") {
      return { error: 400 };
    }
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return { error: 400 };
  }

  if (pathname.includes("\0")) {
    return { error: 400 };
  }

  const normalizedRoot = path.resolve(rootDir);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;
  const relativePath = pathname.replace(/^\/+/, "");
  const resolved = path.resolve(normalizedRoot, relativePath || "index.html");

  if (resolved !== normalizedRoot && !resolved.startsWith(rootWithSep)) {
    return { error: 403 };
  }

  return { filePath: resolved, pathname };
}

async function fileExistsAsFile(targetPath) {
  try {
    const stat = await fsp.stat(targetPath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function startStaticServer(rootDir) {
  const normalizedRoot = path.resolve(rootDir);

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method Not Allowed");
        return;
      }

      const resolved = resolveStaticPath(normalizedRoot, req.url);
      if (resolved.error) {
        res.writeHead(resolved.error, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end(resolved.error === 403 ? "Forbidden" : "Bad Request");
        return;
      }

      let targetPath = resolved.filePath;
      let stat = await fileExistsAsFile(targetPath);

      if (!stat) {
        const indexCandidate = path.join(targetPath, "index.html");
        const indexStat = await fileExistsAsFile(indexCandidate);
        if (indexStat) {
          targetPath = indexCandidate;
          stat = indexStat;
        } else if (!path.extname(resolved.pathname)) {
          const fallback = path.join(normalizedRoot, "index.html");
          const fallbackStat = await fileExistsAsFile(fallback);
          if (fallbackStat) {
            targetPath = fallback;
            stat = fallbackStat;
          }
        }
      }

      if (!stat) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      // Guard against symlink escapes outside the static web root.
      try {
        const realRoot = await fsp.realpath(normalizedRoot);
        const realTarget = await fsp.realpath(targetPath);
        const realRootWithSep = realRoot.endsWith(path.sep)
          ? realRoot
          : realRoot + path.sep;
        if (realTarget !== realRoot && !realTarget.startsWith(realRootWithSep)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Forbidden");
          return;
        }
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const cacheControl =
        ext === ".html" || ext === ".json" || ext === ".webmanifest"
          ? "no-store"
          : "public, max-age=3600";

      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": stat.size,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": cacheControl,
      });

      if (req.method === "HEAD") {
        res.end();
        return;
      }

      const stream = fs.createReadStream(targetPath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end();
      });
      stream.pipe(res);
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Statik sunucu portu alınamadı."));
        return;
      }
      staticServer = server;
      staticOrigin = `http://127.0.0.1:${addr.port}`;
      resolve(staticOrigin);
    });
  });
}

function probeBackendHealth(timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    const req = http.get(BACKEND_HEALTH_URL, (res) => {
      res.resume();
      done(res.statusCode >= 200 && res.statusCode < 300);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => done(false));
  });
}

function checkPythonCanRunUvicorn(bin, cwd) {
  return new Promise((resolve) => {
    const isPath = bin.includes(path.sep) || bin.includes("/");
    if (isPath && !fs.existsSync(bin)) {
      resolve(false);
      return;
    }

    execFile(
      bin,
      ["-c", "import uvicorn, fastapi, pymavlink"],
      {
        cwd,
        timeout: 3000,
        windowsHide: true,
      },
      (err) => {
        resolve(!err);
      }
    );
  });
}

function getEmbeddedBackendPath() {
  const binName =
    process.platform === "win32" ? "semahan-backend.exe" : "semahan-backend";
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "backend-bin", binName);
  }
  return path.join(__dirname, "backend-bin", binName);
}

function spawnManagedBackend(command, args, options, mode) {
  try {
    const child = spawn(command, args, options);

    child.on("error", () => {
      if (backendProcess === child) {
        backendProcess = null;
        backendMode = null;
      }
    });
    child.on("exit", () => {
      if (backendProcess === child) {
        backendProcess = null;
        backendMode = null;
      }
    });

    backendProcess = child;
    backendMode = mode;
    if (isCleaningUp) {
      stopBackend();
    }
    return true;
  } catch {
    backendProcess = null;
    backendMode = null;
    return false;
  }
}

async function startBackendIfNeeded() {
  const alreadyUp = await probeBackendHealth(800);
  if (alreadyUp || isCleaningUp) {
    return;
  }

  const binPath = getEmbeddedBackendPath();
  if (fs.existsSync(binPath)) {
    const recordingsDir = path.join(app.getPath("userData"), "recordings");
    try {
      fs.mkdirSync(recordingsDir, { recursive: true });
    } catch {
      // Allow backend to handle or report directory creation failures.
    }
    const started = spawnManagedBackend(
      binPath,
      [],
      {
        cwd: fs.existsSync(recordingsDir)
          ? path.dirname(recordingsDir)
          : path.dirname(binPath),
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        detached: false,
        env: {
          ...process.env,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
          HOST: "0.0.0.0",
          PORT: String(BACKEND_PORT),
          SEMAHAN_RECORDINGS_DIR: recordingsDir,
        },
      },
      "embedded"
    );
    if (started) {
      return;
    }
  }

  const backendDir = getBackendDir();
  const appPyPath = path.join(backendDir, "app.py");
  if (!fs.existsSync(appPyPath)) {
    return;
  }

  const candidates = [
    path.join(backendDir, ".venv", "bin", "python"),
    path.join(backendDir, ".venv", "Scripts", "python.exe"),
    "python3",
    "python",
  ];

  let chosenPython = null;
  for (const candidate of candidates) {
    if (isCleaningUp) {
      return;
    }
    if (await checkPythonCanRunUvicorn(candidate, backendDir)) {
      chosenPython = candidate;
      break;
    }
  }

  if (!chosenPython || isCleaningUp) {
    return;
  }

  spawnManagedBackend(
    chosenPython,
    ["-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", String(BACKEND_PORT)],
    {
      cwd: backendDir,
      shell: false,
      stdio: "ignore",
      windowsHide: true,
      detached: false,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
    "python"
  );
}

function stopBackend() {
  if (!backendProcess) {
    return;
  }
  const proc = backendProcess;
  backendProcess = null;
  backendMode = null;

  try {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      return;
    }
    if (process.platform === "win32") {
      if (Number.isInteger(proc.pid)) {
        execFile(
          "taskkill",
          ["/pid", String(proc.pid), "/t", "/f"],
          { windowsHide: true },
          () => {}
        );
      }
      return;
    }
    let exited = false;
    let killTimer = null;
    proc.once("exit", () => {
      exited = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    });
    proc.kill("SIGTERM");
    killTimer = setTimeout(() => {
      try {
        if (!exited && proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGKILL");
        }
      } catch {
        // Process already exited.
      }
    }, 2000);
    if (typeof killTimer.unref === "function") {
      killTimer.unref();
    }
  } catch {
    // Ignore errors while shutting down child process.
  }
}

function stopStaticServer() {
  if (!staticServer) {
    return;
  }
  const server = staticServer;
  staticServer = null;
  try {
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    server.close();
  } catch {
    // Ignore close errors during shutdown.
  }
}

function cleanupResources() {
  if (isCleaningUp) {
    return;
  }
  isCleaningUp = true;
  stopBackend();
  stopStaticServer();
}

function showAboutDialog() {
  const backendStatus = backendProcess
    ? backendMode === "embedded"
      ? "Gömülü backend çalışıyor (127.0.0.1:8000)"
      : "Yerel Python backend çalışıyor (127.0.0.1:8000)"
    : "Harici / Tekrar Oynatma modu";
  dialog.showMessageBox(mainWindow || undefined, {
    type: "info",
    title: "Hakkında SEMAHAN GCS",
    message: "SEMAHAN GCS — Yer Kontrol İstasyonu",
    detail: [
      `Sürüm: ${app.getVersion()}`,
      `Platform: ${process.platform} (${process.arch})`,
      `Electron: ${process.versions.electron}`,
      `Backend: ${backendStatus}`,
    ].join("\n"),
    buttons: ["Tamam"],
  });
}

function buildAppMenu() {
  const isMac = process.platform === "darwin";
  const template = [];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { label: "Hakkında SEMAHAN GCS", click: showAboutDialog },
        { type: "separator" },
        { role: "hide", label: "Gizle" },
        { role: "hideOthers", label: "Diğerlerini Gizle" },
        { role: "unhide", label: "Tümünü Göster" },
        { type: "separator" },
        { role: "quit", label: "Çıkış" },
      ],
    });
  }

  template.push(
    {
      label: "Düzenle",
      submenu: [
        { role: "undo", label: "Geri Al" },
        { role: "redo", label: "Yinele" },
        { type: "separator" },
        { role: "cut", label: "Kes" },
        { role: "copy", label: "Kopyala" },
        { role: "paste", label: "Yapıştır" },
        { role: "selectAll", label: "Tümünü Seç" },
      ],
    },
    {
      label: "Görünüm",
      submenu: [
        { role: "reload", label: "Yeniden Yükle" },
        { role: "forceReload", label: "Zorla Yeniden Yükle" },
        { role: "toggleDevTools", label: "Geliştirici Araçları" },
        { type: "separator" },
        { role: "zoomIn", label: "Yakınlaştır" },
        { role: "zoomOut", label: "Uzaklaştır" },
        { role: "resetZoom", label: "Varsayılan Boyut" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Tam Ekran" },
      ],
    },
    {
      label: "Yardım",
      submenu: [
        {
          label: "Hakkında SEMAHAN GCS",
          click: showAboutDialog,
        },
      ],
    }
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function handleExternalNavigation(event, targetUrl) {
  try {
    if (staticOrigin && new URL(targetUrl).origin === staticOrigin) {
      return;
    }
  } catch {
    // Invalid URL — block navigation below.
  }
  event.preventDefault();
  if (isSafeExternalUrl(targetUrl)) {
    shell.openExternal(targetUrl).catch(() => {});
  }
}

async function createMainWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: WINDOW_BG,
    title: "SEMAHAN GCS — Yer Kontrol İstasyonu",
    icon: getIconPath(),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", handleExternalNavigation);
  win.webContents.on("will-redirect", (event, targetUrl, _isInPlace, isMainFrame) => {
    if (!isMainFrame) {
      return;
    }
    handleExternalNavigation(event, targetUrl);
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  mainWindow = win;
  await win.loadURL(staticOrigin);
}

app
  .whenReady()
  .then(async () => {
    buildAppMenu();

    const webRoot = getWebRoot();
    if (!fs.existsSync(path.join(webRoot, "index.html"))) {
      dialog.showErrorBox(
        "SEMAHAN GCS",
        `Web arayüzü dosyaları bulunamadı:\n${webRoot}\n\nLütfen önce frontend derlemesini çalıştırın.`
      );
      app.quit();
      return;
    }

    try {
      await startStaticServer(webRoot);
    } catch (err) {
      dialog.showErrorBox(
        "SEMAHAN GCS",
        `Yerel arayüz sunucusu başlatılamadı:\n${err.message}`
      );
      app.quit();
      return;
    }

    await startBackendIfNeeded();
    if (isCleaningUp) {
      return;
    }
    await createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && staticOrigin && !isCleaningUp) {
        createMainWindow().catch((err) => {
          dialog.showErrorBox(
            "SEMAHAN GCS",
            `Uygulama penceresi açılamadı:\n${err.message}`
          );
        });
      }
    });
  })
  .catch((err) => {
    dialog.showErrorBox(
      "SEMAHAN GCS",
      `Uygulama başlatılamadı:\n${err && err.message ? err.message : String(err)}`
    );
    app.quit();
  });

app.on("before-quit", () => {
  cleanupResources();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    cleanupResources();
    app.quit();
  }
});

process.on("exit", () => {
  stopBackend();
});

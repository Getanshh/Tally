/**
 * TallyBridge desktop app (Windows): an Electron window around apps/desktop.
 *
 * Security: the page runs sandboxed with context isolation and no Node; it can reach only its own
 * files and /api, which this process forwards to the TallyBridge cloud (no CORS opening needed).
 * It never talks to Tally: everything goes through the cloud to the agent (safety rule 1), and
 * sealed calls stay end-to-end encrypted between the page and the agent.
 *
 * Updates: the direct-download build (NSIS) updates itself with electron-updater from the URL set
 * at build time; the Microsoft Store build (MSIX) is updated by the Store.
 */
import { app, BrowserWindow, Menu, net, protocol, session, shell, type Session } from "electron";
import electronUpdater from "electron-updater";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { APP_ORIGIN, CSP, DROP_REQUEST_HEADERS, route } from "./routes";

declare const __CLOUD_URL__: string;
const CLOUD_URL = process.env.TALLYBRIDGE_CLOUD_URL ?? __CLOUD_URL__;
const APP_ROOT = app.isPackaged
  ? join(process.resourcesPath, "desktop")
  : join(__dirname, "..", "..", "desktop", "dist");
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
/** The window's own session: its storage (sign-in, device keys) and its request rules. */
const PARTITION = "persist:tallybridge";

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win: BrowserWindow | null = null;

async function handle(request: Request): Promise<Response> {
  const r = route(request.url, APP_ROOT, CLOUD_URL);
  if (r.kind === "api") {
    const headers = new Headers(request.headers);
    for (const h of DROP_REQUEST_HEADERS) headers.delete(h);
    try {
      return await net.fetch(r.target, {
        method: request.method,
        headers,
        body: ["GET", "HEAD"].includes(request.method) ? null : await request.arrayBuffer(),
        bypassCustomProtocolHandlers: true,
      });
    } catch {
      return Response.json(
        { error: "Can't reach TallyBridge. Check the internet connection." },
        { status: 502 },
      );
    }
  }
  if (r.kind === "file") {
    try {
      return new Response(await readFile(r.path), {
        headers: {
          "content-type": r.type,
          "content-security-policy": CSP,
          "x-content-type-options": "nosniff",
        },
      });
    } catch {
      /* fall through */
    }
  }
  return new Response("Not found", { status: 404 });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: "TallyBridge",
    backgroundColor: "#F5F5F7",
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      partition: PARTITION,
    },
  });
  win.once("ready-to-show", () => win?.show());
  // Links to the web (help, the Claude connector page) open in the browser; nothing else opens.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) e.preventDefault();
  });
  void win.loadURL(`${APP_ORIGIN}/`);
}

function lockDown(ses: Session): void {
  ses.protocol.handle("app", handle);
  // Only notifications (Approval Centre) and writing to the clipboard (copy a code or a link).
  const allowed = (permission: string) =>
    permission === "notifications" || permission === "clipboard-sanitized-write";
  ses.setPermissionRequestHandler((_wc, permission, done) => done(allowed(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  // The window may load nothing but its own origin (no file://, no http:// to anything local).
  // The main process forwards /api with net.fetch on the default session, which this doesn't touch.
  ses.webRequest.onBeforeRequest((details, done) => {
    const u = details.url;
    done({
      cancel: !(
        u.startsWith(`${APP_ORIGIN}/`) ||
        u.startsWith("blob:") ||
        u.startsWith("data:") ||
        u.startsWith("devtools://")
      ),
    });
  });
}

app.whenReady().then(() => {
  lockDown(session.fromPartition(PARTITION));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: "fileMenu" },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
  createWindow();
  if (app.isPackaged && !process.windowsStore) {
    const { autoUpdater } = electronUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    const check = () => void autoUpdater.checkForUpdatesAndNotify().catch(() => undefined);
    check();
    setInterval(check, UPDATE_EVERY_MS);
  }
});

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

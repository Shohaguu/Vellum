const { app, BrowserWindow, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const publicDir = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
};

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

let server = null;
let mainWindow = null;
let appOrigin = null;

function isSafeExternalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return SAFE_EXTERNAL_PROTOCOLS.has(u.protocol);
  } catch {
    return false;
  }
}

function resolvePublicFile(reqPath) {
  let decoded = '/';
  try {
    decoded = decodeURIComponent(reqPath.split('?')[0] || '/');
  } catch {
    return null;
  }
  const normalized = path.posix.normalize('/' + decoded).replace(/^\/+/, '');
  const candidate = path.resolve(publicDir, normalized);
  if (candidate !== publicDir && !candidate.startsWith(publicDir + path.sep)) {
    return null;
  }
  return candidate;
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method not allowed');
        return;
      }

      const rawUrl = req.url || '/';
      let filePath = resolvePublicFile(rawUrl);
      if (!filePath) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const isDirectory = fs.existsSync(filePath) && fs.statSync(filePath).isDirectory();
      if (isDirectory) {
        filePath = path.join(filePath, 'index.html');
      }

      const exists = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
      if (!exists) {
        // SPA fallback for extension-less navigation requests
        if (!path.extname(rawUrl.split('?')[0] || '')) {
          const fallback = path.join(publicDir, 'index.html');
          if (fs.existsSync(fallback)) {
            filePath = fallback;
          } else {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const headers = {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css' ? 'no-cache' : 'public, max-age=3600',
      };

      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end('Internal server error');
      });
      stream.pipe(res);
    });

    const PRIMARY_PORT = 47831;
    const MAX_PORT = 47835;

    const tryListen = (port) => {
      const onError = (err) => {
        srv.removeListener('listening', onListening);
        if (err && err.code === 'EADDRINUSE' && port < MAX_PORT) {
          tryListen(port + 1);
          return;
        }
        reject(err);
      };
      const onListening = () => {
        srv.removeListener('error', onError);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Could not bind local server address'));
          return;
        }
        server = srv;
        appOrigin = `http://127.0.0.1:${addr.port}`;
        resolve(appOrigin);
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(port, '127.0.0.1');
    };

    tryListen(PRIMARY_PORT);
  });
}

function createWindow(url) {
  const iconPath = path.join(publicDir, 'icons', 'icon-512.png');
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 420,
    minHeight: 560,
    title: 'Vellum',
    backgroundColor: '#e6e3db',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  win.setMenuBarVisibility(false);

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (isSafeExternalUrl(targetUrl)) {
      shell.openExternal(targetUrl).catch(() => {});
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (appOrigin && targetUrl.startsWith(appOrigin)) return;
    event.preventDefault();
    if (isSafeExternalUrl(targetUrl)) {
      shell.openExternal(targetUrl).catch(() => {});
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadURL(url);
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const origin = await startStaticServer();
      mainWindow = createWindow(origin);
    } catch (err) {
      console.error('Failed to start Vellum:', err);
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && appOrigin) {
        mainWindow = createWindow(appOrigin);
      }
    });
  });

  app.on('before-quit', () => {
    if (server) {
      server.close();
      server = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

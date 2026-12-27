import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, 'public');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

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
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
};

const NO_STORE = 'no-store, no-cache, must-revalidate, proxy-revalidate';
function setNoCache(res, isHtml = false) {
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (isHtml) {
    res.setHeader('Clear-Site-Data', '"cache"');
  }
}

// Serve Vellum static assets verbatim from /public
app.use(
  express.static(publicDir, {
    index: 'index.html',
    fallthrough: true,
    etag: false,
    lastModified: false,
    setHeaders(res, filePath) {
      const ext = path.extname(filePath).toLowerCase();
      if (MIME_TYPES[ext]) {
        res.setHeader('Content-Type', MIME_TYPES[ext]);
      }
      // Force preview iframe & browsers to fetch fresh app shell and modules immediately
      if (path.basename(filePath) === 'sw.js') {
        setNoCache(res);
        res.setHeader('Service-Worker-Allowed', '/');
      } else if (ext === '.html') {
        setNoCache(res, true);
      } else if (['.js', '.mjs', '.css', '.webmanifest'].includes(ext)) {
        setNoCache(res);
      }
    },
  }),
);

// SPA fallback only for extension-less HTML navigation requests
app.get('*', (req, res, next) => {
  if (req.method !== 'GET' || path.extname(req.path)) {
    return next();
  }
  const indexPath = path.join(publicDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    setNoCache(res, true);
    res.setHeader('Content-Type', MIME_TYPES['.html']);
    return res.sendFile(indexPath, { etag: false, lastModified: false });
  }
  return res.status(404).send('Not found');
});

app.use((_req, res) => {
  res.status(404).send('Not found');
});

app.listen(PORT, HOST, () => {
  console.log(`Folio server listening on http://${HOST}:${PORT}`);
});

/**
 * Zero-dependency offline production web server for Windows native mode.
 * Serves built client/dist static assets and proxies /api/* to the local Express backend.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const WEB_PORT = Number(process.env.WEB_PORT || 3000);
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';
const API_HOST = process.env.API_PROXY_HOST || '127.0.0.1';
const API_PORT = Number(process.env.API_PORT || 5000);
const DIST_DIR = path.resolve(process.env.CLIENT_DIST_DIR || path.join(__dirname, '..', 'client', 'dist'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.csv': 'text/csv; charset=utf-8',
};

function proxyApiRequest(req, res) {
  const headers = { ...req.headers };
  headers.host = `${API_HOST}:${API_PORT}`;
  headers['x-forwarded-for'] = req.socket.remoteAddress || '127.0.0.1';
  headers['x-forwarded-proto'] = 'http';

  const proxyReq = http.request(
    {
      hostname: API_HOST,
      port: API_PORT,
      path: req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(
      JSON.stringify({
        error: {
          code: 'BAD_GATEWAY',
          message: `Backend API unreachable (${err.message})`,
        },
      })
    );
  });

  req.pipe(proxyReq);
}

function serveStaticFile(req, res) {
  const urlPath = (req.url || '/').split('?')[0];
  const safePath = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath === '/' ? 'index.html' : safePath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('NexTrial frontend build (client/dist) not found. Run npm run build in client/.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  if ((req.url || '').startsWith('/api/')) {
    return proxyApiRequest(req, res);
  }
  return serveStaticFile(req, res);
});

server.listen(WEB_PORT, BIND_HOST, () => {
  console.log(`[NexTrial Web] Serving production build from ${DIST_DIR}`);
  console.log(`[NexTrial Web] Listening on http://${BIND_HOST}:${WEB_PORT} -> /api/* proxied to http://${API_HOST}:${API_PORT}`);
});

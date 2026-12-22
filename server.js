const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  handleActivate,
  handleStatus,
  handleAdminLogin,
  handleAdminGetLicenses,
  handleAdminCreateLicenses,
  handleAdminAction,
  sendJson,
} = require('./lib/license-core');

const PORT = Number(process.env.PORT) || 4173;
const ROOT = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const reqUrl = (req.url || '/').split('?')[0];

  if (reqUrl.startsWith('/api/')) {
    try {
      if (req.method === 'POST' && reqUrl === '/api/license/activate') {
        await handleActivate(req, res);
        return;
      }
      if (req.method === 'POST' && reqUrl === '/api/license/status') {
        await handleStatus(req, res);
        return;
      }
      if (req.method === 'POST' && reqUrl === '/api/admin/login') {
        await handleAdminLogin(req, res);
        return;
      }
      if (req.method === 'GET' && reqUrl === '/api/admin/licenses') {
        await handleAdminGetLicenses(req, res);
        return;
      }
      if (req.method === 'POST' && reqUrl === '/api/admin/licenses') {
        await handleAdminCreateLicenses(req, res);
        return;
      }
      if (req.method === 'POST' && reqUrl === '/api/admin/licenses/action') {
        await handleAdminAction(req, res);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Endpoint tidak ditemukan.' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || 'Kesalahan server.' });
    }
    return;
  }

  let relPath = decodeURIComponent(reqUrl);
  if (relPath === '/') relPath = '/index.html';
  if (relPath === '/admin') relPath = '/admin.html';

  const safePath = path.normalize(path.join(ROOT, relPath));
  if (!safePath.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(safePath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }

    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`LUMEYRA CINEMA berjalan di http://localhost:${PORT}`);
});

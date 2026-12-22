const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 4173;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const LICENSES_FILE = path.join(DATA_DIR, 'licenses.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Operator@ultimate6661.com';
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const adminSessions = new Map(); // token -> expiresAt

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

function ensureStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(LICENSES_FILE)) {
    fs.writeFileSync(LICENSES_FILE, JSON.stringify([], null, 2), 'utf8');
  }
}

function loadLicenses() {
  ensureStorage();
  try {
    const raw = fs.readFileSync(LICENSES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveLicenses(list) {
  ensureStorage();
  const tmpFile = `${LICENSES_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmpFile, LICENSES_FILE);
}

function refreshLicenseStatuses(list, now = Date.now()) {
  let changed = false;
  for (const item of list) {
    if (item.status === 'active' && item.expiresAt && now >= item.expiresAt) {
      item.status = 'expired';
      changed = true;
    }
  }
  if (changed) saveLicenses(list);
  return list;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Body terlalu besar.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(new Error('Format JSON tidak valid.'));
      }
    });
    req.on('error', reject);
  });
}

function generateLicenseCode(days, existingSet) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 25; attempt++) {
    const bytes = crypto.randomBytes(6);
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += alphabet[bytes[i] % alphabet.length];
    }
    const code = `LUM-${days}D-${suffix}`;
    if (!existingSet.has(code)) return code;
  }
  return `LUM-${days}D-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function verifyPassword(input) {
  const a = Buffer.from(String(input || ''), 'utf8');
  const b = Buffer.from(ADMIN_PASSWORD, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isValidAdminSession(req) {
  const token = String(req.headers['x-admin-token'] || '').trim();
  if (!token) return false;
  const exp = adminSessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

async function handleApi(req, res, reqUrl) {
  const now = Date.now();

  if (req.method === 'POST' && reqUrl === '/api/license/activate') {
    const body = await readJsonBody(req);
    const rawCode = String(body.code || '').trim();
    const deviceId = String(body.deviceId || '').trim().slice(0, 80);

    if (!rawCode) {
      sendJson(res, 400, { ok: false, error: 'Masukkan kode akses terlebih dahulu.' });
      return;
    }

    if (verifyPassword(rawCode)) {
      const adminToken = crypto.randomBytes(24).toString('hex');
      adminSessions.set(adminToken, now + SESSION_TTL_MS);
      sendJson(res, 200, {
        ok: true,
        role: 'admin',
        adminToken,
        serverNow: now,
      });
      return;
    }

    const code = rawCode.toUpperCase();
    const list = refreshLicenseStatuses(loadLicenses(), now);
    const lic = list.find((item) => item.code === code);
    if (!lic) {
      sendJson(res, 404, { ok: false, error: 'Kode akses tidak ditemukan.' });
      return;
    }
    if (lic.status === 'revoked') {
      sendJson(res, 403, { ok: false, error: 'Kode akses ini telah dinonaktifkan oleh admin.' });
      return;
    }
    if (lic.status === 'expired') {
      sendJson(res, 403, { ok: false, error: 'Masa aktif kode ini telah berakhir.' });
      return;
    }

    if (lic.status === 'unused') {
      lic.status = 'active';
      lic.activatedAt = now;
      lic.expiresAt = now + lic.days * DAY_MS;
      lic.deviceId = deviceId || null;
      saveLicenses(list);
    } else if (lic.status === 'active') {
      if (lic.deviceId && deviceId && lic.deviceId !== deviceId) {
        sendJson(res, 403, {
          ok: false,
          error: 'Kode akses ini sedang aktif di perangkat lain. Hubungi admin untuk reset perangkat.',
        });
        return;
      }
      if (!lic.deviceId && deviceId) {
        lic.deviceId = deviceId;
        saveLicenses(list);
      }
    }

    sendJson(res, 200, {
      ok: true,
      role: 'renter',
      code: lic.code,
      days: lic.days,
      note: lic.note || '',
      activatedAt: lic.activatedAt,
      expiresAt: lic.expiresAt,
      remainingMs: Math.max(0, lic.expiresAt - now),
      serverNow: now,
    });
    return;
  }

  if (req.method === 'POST' && reqUrl === '/api/license/status') {
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim().toUpperCase();
    const deviceId = String(body.deviceId || '').trim().slice(0, 80);

    if (!code) {
      sendJson(res, 400, { ok: false, active: false, error: 'Kode akses kosong.' });
      return;
    }

    const list = refreshLicenseStatuses(loadLicenses(), now);
    const lic = list.find((item) => item.code === code);
    if (!lic) {
      sendJson(res, 404, { ok: false, active: false, error: 'Kode akses tidak ditemukan.' });
      return;
    }
    if (lic.status === 'revoked') {
      sendJson(res, 403, { ok: false, active: false, error: 'Kode akses telah diblokir oleh admin.' });
      return;
    }
    if (lic.status === 'expired' || (lic.expiresAt && now >= lic.expiresAt)) {
      sendJson(res, 403, { ok: false, active: false, expired: true, error: 'Masa aktif telah berakhir.' });
      return;
    }
    if (lic.status !== 'active') {
      sendJson(res, 403, { ok: false, active: false, error: 'Kode akses belum diaktifkan.' });
      return;
    }
    if (lic.deviceId && deviceId && lic.deviceId !== deviceId) {
      sendJson(res, 403, {
        ok: false,
        active: false,
        error: 'Sesi dialihkan ke perangkat lain atau di-reset admin.',
      });
      return;
    }

    sendJson(res, 200, {
      ok: true,
      active: true,
      code: lic.code,
      days: lic.days,
      expiresAt: lic.expiresAt,
      remainingMs: Math.max(0, lic.expiresAt - now),
      serverNow: now,
    });
    return;
  }

  if (req.method === 'POST' && reqUrl === '/api/admin/login') {
    const body = await readJsonBody(req);
    if (!verifyPassword(body.password)) {
      sendJson(res, 401, { ok: false, error: 'Password admin salah.' });
      return;
    }
    const token = crypto.randomBytes(24).toString('hex');
    adminSessions.set(token, now + SESSION_TTL_MS);
    sendJson(res, 200, { ok: true, token });
    return;
  }

  if (reqUrl.startsWith('/api/admin/')) {
    if (!isValidAdminSession(req)) {
      sendJson(res, 401, { ok: false, error: 'Sesi admin tidak valid atau sudah berakhir.' });
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/admin/licenses') {
      const list = refreshLicenseStatuses(loadLicenses(), now);
      const sorted = [...list].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      sendJson(res, 200, { ok: true, licenses: sorted, serverNow: now });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/admin/licenses') {
      const body = await readJsonBody(req);
      const days = Number(body.days);
      const count = Math.min(20, Math.max(1, Number(body.count) || 1));
      const note = String(body.note || '').trim().slice(0, 80);

      if (!Number.isInteger(days) || days < 1 || days > 7) {
        sendJson(res, 400, { ok: false, error: 'Durasi harus antara 1 sampai 7 hari.' });
        return;
      }

      const list = refreshLicenseStatuses(loadLicenses(), now);
      const existing = new Set(list.map((l) => l.code));
      const created = [];

      for (let i = 0; i < count; i++) {
        const code = generateLicenseCode(days, existing);
        existing.add(code);
        const entry = {
          code,
          days,
          note,
          status: 'unused',
          createdAt: now,
          activatedAt: null,
          expiresAt: null,
          deviceId: null,
        };
        list.push(entry);
        created.push(entry);
      }

      saveLicenses(list);
      sendJson(res, 200, { ok: true, created, serverNow: now });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/admin/licenses/action') {
      const body = await readJsonBody(req);
      const code = String(body.code || '').trim().toUpperCase();
      const action = String(body.action || '').trim();

      const list = refreshLicenseStatuses(loadLicenses(), now);
      const idx = list.findIndex((item) => item.code === code);
      if (idx === -1) {
        sendJson(res, 404, { ok: false, error: 'Kode tidak ditemukan.' });
        return;
      }

      const target = list[idx];
      if (action === 'delete') {
        list.splice(idx, 1);
      } else if (action === 'revoke') {
        target.status = 'revoked';
      } else if (action === 'reset-device') {
        target.deviceId = null;
      } else if (action === 'reactivate') {
        if (target.expiresAt && now < target.expiresAt) {
          target.status = 'active';
        } else {
          target.status = 'unused';
          target.activatedAt = null;
          target.expiresAt = null;
          target.deviceId = null;
        }
      } else {
        sendJson(res, 400, { ok: false, error: 'Aksi tidak dikenal.' });
        return;
      }

      saveLicenses(list);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: 'Endpoint tidak ditemukan.' });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = (req.url || '/').split('?')[0];

  if (reqUrl.startsWith('/api/')) {
    try {
      await handleApi(req, res, reqUrl);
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

ensureStorage();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`LUMEYRA CINEMA berjalan di http://localhost:${PORT}`);
  console.log(`Panel Admin: http://localhost:${PORT}/admin.html`);
});

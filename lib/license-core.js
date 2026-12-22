const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const LICENSES_FILE = path.join(DATA_DIR, 'licenses.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Operator@ultimate6661.com';
const TOKEN_SECRET =
  process.env.TOKEN_SECRET ||
  crypto.createHash('sha256').update(`lumeyra-secret:${ADMIN_PASSWORD}`).digest('hex');

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function hmacHex(payload) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex');
}

function safeEqualStr(aStr, bStr) {
  const a = Buffer.from(String(aStr || ''), 'utf8');
  const b = Buffer.from(String(bStr || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyPassword(input) {
  return safeEqualStr(String(input || ''), ADMIN_PASSWORD);
}

function createAdminToken(now = Date.now()) {
  const exp = now + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = `adm.${exp}.${nonce}`;
  const sig = hmacHex(payload).slice(0, 32);
  return `${payload}.${sig}`;
}

function verifyAdminToken(token, now = Date.now()) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 4 || parts[0] !== 'adm') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || now > exp) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expectedSig = hmacHex(payload).slice(0, 32);
  return safeEqualStr(parts[3], expectedSig);
}

function shortCodeSig(days, nonce) {
  const digest = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`code:${days}:${nonce}`)
    .digest();
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ALPHABET[digest[i] % ALPHABET.length];
  }
  return out;
}

function generateSignedCode(days, existingSet = new Set()) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const bytes = crypto.randomBytes(6);
    let nonce = '';
    for (let i = 0; i < 6; i++) {
      nonce += ALPHABET[bytes[i] % ALPHABET.length];
    }
    const sig = shortCodeSig(days, nonce);
    const code = `LUM-${days}D-${nonce}-${sig}`;
    if (!existingSet.has(code)) return code;
  }
  const fallbackNonce = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LUM-${days}D-${fallbackNonce}-${shortCodeSig(days, fallbackNonce)}`;
}

function parseSignedCode(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  const match = code.match(/^LUM-([1-7])D-([A-Z0-9]{6})-([A-Z0-9]{6})$/);
  if (!match) return null;
  const days = Number(match[1]);
  const nonce = match[2];
  const sig = match[3];
  const expected = shortCodeSig(days, nonce);
  if (!safeEqualStr(sig, expected)) return null;
  return { code, days };
}

function createReceipt(data) {
  const payloadObj = {
    c: data.code,
    d: data.days,
    a: data.activatedAt,
    e: data.expiresAt,
    v: data.deviceId || '',
  };
  const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = hmacHex(`rcpt.${b64}`).slice(0, 32);
  return `${b64}.${sig}`;
}

function verifyReceipt(receipt, expectedCode) {
  const parts = String(receipt || '').trim().split('.');
  if (parts.length !== 2) return null;
  const expectedSig = hmacHex(`rcpt.${parts[0]}`).slice(0, 32);
  if (!safeEqualStr(parts[1], expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (expectedCode && parsed.c !== expectedCode) return null;
    if (!Number.isFinite(parsed.a) || !Number.isFinite(parsed.e)) return null;
    return {
      code: parsed.c,
      days: parsed.d,
      activatedAt: parsed.a,
      expiresAt: parsed.e,
      deviceId: parsed.v || '',
    };
  } catch (_) {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const header = String((req && req.headers && req.headers.cookie) || '');
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function cookieKeyForCode(code) {
  const hash = crypto.createHash('sha1').update(code).digest('hex').slice(0, 12);
  return `lum_rcpt_${hash}`;
}

// Storage backend: Upstash/Vercel KV REST -> Local JSON file -> Stateless fallback
function getKvConfig() {
  const url =
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.STORAGE_KV_REST_API_URL ||
    '';
  const token =
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.STORAGE_KV_REST_API_TOKEN ||
    '';
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

function isVercelReadOnly() {
  return process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
}

async function loadLicenses() {
  const kv = getKvConfig();
  if (kv) {
    try {
      const res = await fetch(kv.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['GET', 'lumeyra_licenses_v1']),
      });
      const data = await res.json();
      if (data && data.result) {
        let parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        return { mode: 'kv', list: Array.isArray(parsed) ? parsed : [] };
      }
      return { mode: 'kv', list: [] };
    } catch (_) {
      return { mode: 'kv', list: [] };
    }
  }

  if (isVercelReadOnly()) {
    return { mode: 'stateless', list: [] };
  }

  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(LICENSES_FILE)) {
      fs.writeFileSync(LICENSES_FILE, JSON.stringify([], null, 2), 'utf8');
    }
    const raw = fs.readFileSync(LICENSES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { mode: 'file', list: Array.isArray(parsed) ? parsed : [] };
  } catch (_) {
    return { mode: 'file', list: [] };
  }
}

async function saveLicenses(mode, list) {
  if (mode === 'kv') {
    const kv = getKvConfig();
    if (!kv) return;
    const res = await fetch(kv.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', 'lumeyra_licenses_v1', JSON.stringify(list)]),
    });
    if (!res.ok) {
      throw new Error(`Gagal menyimpan ke database KV (HTTP ${res.status}).`);
    }
    return;
  }

  if (mode === 'file') {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${LICENSES_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmpFile, LICENSES_FILE);
  }
}

async function refreshLicenseStatuses(store, now = Date.now()) {
  let changed = false;
  for (const item of store.list) {
    if (item.status === 'active' && item.expiresAt && now >= item.expiresAt) {
      item.status = 'expired';
      changed = true;
    }
  }
  if (changed) await saveLicenses(store.mode, store.list);
  return store;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    try {
      return Promise.resolve(JSON.parse(req.body || '{}'));
    } catch (_) {
      return Promise.reject(new Error('Format JSON tidak valid.'));
    }
  }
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

async function handleActivate(req, res) {
  const now = Date.now();
  const body = await readJsonBody(req);
  const rawCode = String(body.code || '').trim();
  const deviceId = String(body.deviceId || '').trim().slice(0, 80);
  const clientReceipt = String(body.receipt || '').trim();

  if (!rawCode) {
    sendJson(res, 400, { ok: false, error: 'Masukkan kode akses terlebih dahulu.' });
    return;
  }

  if (verifyPassword(rawCode)) {
    const adminToken = createAdminToken(now);
    sendJson(res, 200, {
      ok: true,
      role: 'admin',
      adminToken,
      serverNow: now,
    });
    return;
  }

  const code = rawCode.toUpperCase();
  const store = await refreshLicenseStatuses(await loadLicenses(), now);

  if (store.mode === 'stateless') {
    const parsed = parseSignedCode(code);
    if (!parsed) {
      sendJson(res, 404, { ok: false, error: 'Kode akses tidak ditemukan.' });
      return;
    }

    const cookies = parseCookies(req);
    const cookieName = cookieKeyForCode(code);
    const existing =
      verifyReceipt(cookies[cookieName], code) || verifyReceipt(clientReceipt, code);

    let activatedAt = now;
    let expiresAt = now + parsed.days * DAY_MS;

    if (existing) {
      if (now >= existing.expiresAt) {
        sendJson(res, 403, { ok: false, error: 'Masa aktif kode ini telah berakhir.' });
        return;
      }
      if (existing.deviceId && deviceId && existing.deviceId !== deviceId) {
        sendJson(res, 403, {
          ok: false,
          error: 'Kode akses ini sedang aktif di perangkat lain. Hubungi admin untuk reset perangkat.',
        });
        return;
      }
      activatedAt = existing.activatedAt;
      expiresAt = existing.expiresAt;
    }

    const receipt = createReceipt({
      code,
      days: parsed.days,
      activatedAt,
      expiresAt,
      deviceId: (existing && existing.deviceId) || deviceId || '',
    });

    const maxAgeSec = Math.max(60, Math.ceil((expiresAt - now) / 1000));
    const setCookie = `${cookieName}=${encodeURIComponent(receipt)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;

    sendJson(
      res,
      200,
      {
        ok: true,
        role: 'renter',
        code,
        days: parsed.days,
        activatedAt,
        expiresAt,
        remainingMs: Math.max(0, expiresAt - now),
        receipt,
        serverNow: now,
      },
      { 'Set-Cookie': setCookie }
    );
    return;
  }

  const lic = store.list.find((item) => item.code === code);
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
    await saveLicenses(store.mode, store.list);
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
      await saveLicenses(store.mode, store.list);
    }
  }

  const receipt = createReceipt({
    code: lic.code,
    days: lic.days,
    activatedAt: lic.activatedAt,
    expiresAt: lic.expiresAt,
    deviceId: lic.deviceId || deviceId || '',
  });

  sendJson(res, 200, {
    ok: true,
    role: 'renter',
    code: lic.code,
    days: lic.days,
    note: lic.note || '',
    activatedAt: lic.activatedAt,
    expiresAt: lic.expiresAt,
    remainingMs: Math.max(0, lic.expiresAt - now),
    receipt,
    serverNow: now,
  });
}

async function handleStatus(req, res) {
  const now = Date.now();
  const body = await readJsonBody(req);
  const code = String(body.code || '').trim().toUpperCase();
  const deviceId = String(body.deviceId || '').trim().slice(0, 80);
  const clientReceipt = String(body.receipt || '').trim();

  if (!code) {
    sendJson(res, 400, { ok: false, active: false, error: 'Kode akses kosong.' });
    return;
  }

  const store = await refreshLicenseStatuses(await loadLicenses(), now);

  if (store.mode === 'stateless') {
    const parsed = parseSignedCode(code);
    if (!parsed) {
      sendJson(res, 404, { ok: false, active: false, error: 'Kode akses tidak ditemukan.' });
      return;
    }
    const cookies = parseCookies(req);
    const cookieName = cookieKeyForCode(code);
    const existing =
      verifyReceipt(cookies[cookieName], code) || verifyReceipt(clientReceipt, code);

    if (!existing) {
      sendJson(res, 403, { ok: false, active: false, error: 'Kode akses belum diaktifkan.' });
      return;
    }
    if (now >= existing.expiresAt) {
      sendJson(res, 403, {
        ok: false,
        active: false,
        expired: true,
        error: 'Masa aktif telah berakhir.',
      });
      return;
    }
    if (existing.deviceId && deviceId && existing.deviceId !== deviceId) {
      sendJson(res, 403, {
        ok: false,
        active: false,
        error: 'Kode akses ini sedang aktif di perangkat lain. Hubungi admin untuk reset perangkat.',
      });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      active: true,
      code,
      days: parsed.days,
      expiresAt: existing.expiresAt,
      remainingMs: Math.max(0, existing.expiresAt - now),
      serverNow: now,
    });
    return;
  }

  const lic = store.list.find((item) => item.code === code);
  if (!lic) {
    sendJson(res, 404, { ok: false, active: false, error: 'Kode akses tidak ditemukan.' });
    return;
  }
  if (lic.status === 'revoked') {
    sendJson(res, 403, { ok: false, active: false, error: 'Kode akses telah diblokir oleh admin.' });
    return;
  }
  if (lic.status === 'expired' || (lic.expiresAt && now >= lic.expiresAt)) {
    sendJson(res, 403, {
      ok: false,
      active: false,
      expired: true,
      error: 'Masa aktif telah berakhir.',
    });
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
}

async function handleAdminLogin(req, res) {
  const now = Date.now();
  const body = await readJsonBody(req);
  if (!verifyPassword(body.password)) {
    sendJson(res, 401, { ok: false, error: 'Password admin salah.' });
    return;
  }
  const token = createAdminToken(now);
  sendJson(res, 200, { ok: true, token, serverNow: now });
}

function requireAdmin(req, res) {
  const token = req.headers && req.headers['x-admin-token'];
  if (!verifyAdminToken(token)) {
    sendJson(res, 401, { ok: false, error: 'Sesi admin tidak valid atau sudah berakhir.' });
    return false;
  }
  return true;
}

async function handleAdminGetLicenses(req, res) {
  if (!requireAdmin(req, res)) return;
  const now = Date.now();
  const store = await refreshLicenseStatuses(await loadLicenses(), now);
  const sorted = [...store.list].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  sendJson(res, 200, { ok: true, mode: store.mode, licenses: sorted, serverNow: now });
}

async function handleAdminCreateLicenses(req, res) {
  if (!requireAdmin(req, res)) return;
  const now = Date.now();
  const body = await readJsonBody(req);
  const days = Number(body.days);
  const count = Math.min(20, Math.max(1, Number(body.count) || 1));
  const note = String(body.note || '').trim().slice(0, 80);

  if (!Number.isInteger(days) || days < 1 || days > 7) {
    sendJson(res, 400, { ok: false, error: 'Durasi harus antara 1 sampai 7 hari.' });
    return;
  }

  const store = await refreshLicenseStatuses(await loadLicenses(), now);
  const existing = new Set(store.list.map((l) => l.code));
  const created = [];

  for (let i = 0; i < count; i++) {
    const code = generateSignedCode(days, existing);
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
    store.list.push(entry);
    created.push(entry);
  }

  await saveLicenses(store.mode, store.list);
  sendJson(res, 200, { ok: true, mode: store.mode, created, serverNow: now });
}

async function handleAdminAction(req, res) {
  if (!requireAdmin(req, res)) return;
  const now = Date.now();
  const body = await readJsonBody(req);
  const code = String(body.code || '').trim().toUpperCase();
  const action = String(body.action || '').trim();

  const store = await refreshLicenseStatuses(await loadLicenses(), now);
  if (store.mode === 'stateless') {
    sendJson(res, 200, { ok: true, mode: 'stateless' });
    return;
  }

  const idx = store.list.findIndex((item) => item.code === code);
  if (idx === -1) {
    sendJson(res, 404, { ok: false, error: 'Kode tidak ditemukan.' });
    return;
  }

  const target = store.list[idx];
  if (action === 'delete') {
    store.list.splice(idx, 1);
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

  await saveLicenses(store.mode, store.list);
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleActivate,
  handleStatus,
  handleAdminLogin,
  handleAdminGetLicenses,
  handleAdminCreateLicenses,
  handleAdminAction,
  sendJson,
};


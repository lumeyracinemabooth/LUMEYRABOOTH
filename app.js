(function () {
  'use strict';

  function makeLogoSvg(gradId) {
    return `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 220" width="520" height="220">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#D4B26A"/>
            <stop offset="45%" stop-color="#B08A3E"/>
            <stop offset="100%" stop-color="#8A6929"/>
          </linearGradient>
        </defs>
        <path d="M210 96 C235 88, 260 56, 255 30 C252 14, 232 16, 224 38 L206 118 C196 142, 178 140, 172 126 C166 112, 184 102, 202 108 C222 115, 254 134, 276 130 C288 128, 298 119, 304 112"
              fill="none" stroke="url(#${gradId})" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
        <g transform="translate(274, 72)">
          <circle cx="0" cy="0" r="29" fill="none" stroke="url(#${gradId})" stroke-width="3.2"/>
          <circle cx="0" cy="0" r="24" fill="none" stroke="url(#${gradId})" stroke-width="1"/>
          <path d="M0 -24 L11 -6 M21 -12 L6 4 M21 12 L1 12 M0 24 L-11 6 M-21 12 L-6 -4 M-21 -12 L-1 -12"
                stroke="url(#${gradId})" stroke-width="2.2" stroke-linecap="round"/>
          <circle cx="0" cy="0" r="9.5" fill="#FFFFFF"/>
        </g>
        <text x="260" y="190" text-anchor="middle" fill="url(#${gradId})"
              font-family="Cinzel, Georgia, serif" font-size="40" font-weight="500" letter-spacing="4">LUMEYRA CINEMA</text>
      </svg>
    `;
  }

  const DEVICE_ID_KEY = 'lumeyra_device_id_v1';
  const ACTIVE_CODE_KEY = 'lumeyra_active_code_v1';
  const ADMIN_SESSION_KEY = 'lumeyra_admin_session_v1';
  const RECEIPTS_KEY = 'lumeyra_receipts_v1';
  const ADMIN_LOCAL_CODES_KEY = 'lumeyra_admin_local_codes_v1';

  const POLL_MS = 60;
  const OBSERVER_SWEEP_MS = 200;
  const PENDING_RETRY_MS = 25;
  const WORKER_CONCURRENCY = 4;
  const MAX_HISTORY = 24;
  const LICENSE_CHECK_INTERVAL_MS = 20000;

  const STATUS_LABELS = {
    unused: 'Belum Dipakai',
    active: 'Aktif',
    expired: 'Habis',
    revoked: 'Diblokir',
  };

  const state = {
    inDir: null,
    outDir: null,
    previewedFiles: new Set(),
    syncedFiles: new Set(),
    uploadingFiles: new Set(),
    failedUploadFiles: new Set(),
    existingOutputNames: new Set(),
    inFlightFiles: new Set(),
    pendingFiles: new Map(),
    failedFiles: new Set(),
    totalIncomingEligible: 0,
    isScanning: false,
    isStarting: false,
    isRunning: false,
    runToken: 0,
    loopTimer: null,
    wakeResolve: null,
    fsObserver: null,
    observerActive: false,
    customFrameImg: null,
    currentPhotoImg: null,
    currentPhotoName: 'HASIL_FRAME.jpg',
    currentPhotoId: null,
    history: [],
    processed: 0,
    seqCounter: 0,
    deviceId: '',
    role: '', // 'admin' | 'renter' | ''
    adminToken: '',
    adminSelectedDays: 1,
    adminFilter: 'all',
    adminLicenses: [],
    adminServerOffsetMs: 0,
    adminModalTimer: null,
    license: null, // { code, days, expiresAt, serverOffsetMs }
    countdownTimer: null,
    statusPollTimer: null,
  };

  const canvas = document.getElementById('previewCanvas');
  const exportCanvasPool = Array.from({ length: WORKER_CONCURRENCY }, () =>
    document.createElement('canvas')
  );

  function getOrCreateDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY);
      if (!id) {
        id =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : 'DEV_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem(DEVICE_ID_KEY, id);
      }
      return id;
    } catch (_) {
      return 'DEV_TEMP';
    }
  }

  function getServerNow() {
    const offset = state.license ? state.license.serverOffsetMs : 0;
    return Date.now() + offset;
  }

  function getRemainingMs() {
    if (!state.license || !state.license.expiresAt) return 0;
    return Math.max(0, state.license.expiresAt - getServerNow());
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (days > 0) {
      return `${days}h ${hours}j ${mins}m`;
    }
    return `${hours}j ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}d`;
  }

  function getSavedReceipt(code) {
    try {
      const map = JSON.parse(localStorage.getItem(RECEIPTS_KEY) || '{}');
      return map[String(code || '').trim().toUpperCase()] || '';
    } catch (_) {
      return '';
    }
  }

  function saveReceipt(code, receipt) {
    if (!code || !receipt) return;
    try {
      const map = JSON.parse(localStorage.getItem(RECEIPTS_KEY) || '{}');
      map[String(code).trim().toUpperCase()] = receipt;
      localStorage.setItem(RECEIPTS_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function getAdminLocalCodes() {
    try {
      const arr = JSON.parse(localStorage.getItem(ADMIN_LOCAL_CODES_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveAdminLocalCodes(arr) {
    try {
      localStorage.setItem(ADMIN_LOCAL_CODES_KEY, JSON.stringify(arr));
    } catch (_) {}
  }

  function hasValidAccess() {
    if (state.role === 'admin' && state.adminToken) return true;
    return Boolean(state.role === 'renter' && state.license && getRemainingMs() > 0);
  }

  function showLicenseGate(message = '') {
    stopMonitoring();
    state.role = '';
    state.adminToken = '';
    state.license = null;
    if (state.countdownTimer) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
    }
    if (state.statusPollTimer) {
      clearInterval(state.statusPollTimer);
      state.statusPollTimer = null;
    }
    if (state.adminModalTimer) {
      clearInterval(state.adminModalTimer);
      state.adminModalTimer = null;
    }
    document.getElementById('adminModal').classList.remove('open');
    document.getElementById('btnOpenAdminModal').style.display = 'none';
    document.getElementById('rentalPill').style.display = 'none';
    document.getElementById('btnSwitchCode').style.display = 'none';
    document.getElementById('licenseError').textContent = message;
    document.getElementById('licenseGate').classList.add('open');
  }

  function startLicenseTimers() {
    if (state.countdownTimer) clearInterval(state.countdownTimer);
    if (state.statusPollTimer) clearInterval(state.statusPollTimer);

    const updateCountdownText = () => {
      if (!state.license) return;
      const rem = getRemainingMs();
      if (rem <= 0) {
        try {
          localStorage.removeItem(ACTIVE_CODE_KEY);
        } catch (_) {}
        showLicenseGate('Masa aktif telah berakhir. Masukkan kode baru untuk melanjutkan.');
        return;
      }
      document.getElementById('rentalCountdown').textContent =
        `Aktif ${state.license.days} Hari • ${formatDuration(rem)}`;
    };

    updateCountdownText();
    state.countdownTimer = setInterval(updateCountdownText, 1000);

    state.statusPollTimer = setInterval(async () => {
      if (!state.license) return;
      try {
        const res = await fetch('/api/license/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: state.license.code,
            deviceId: state.deviceId,
            receipt: getSavedReceipt(state.license.code),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.active) {
          try {
            localStorage.removeItem(ACTIVE_CODE_KEY);
          } catch (_) {}
          showLicenseGate(data.error || 'Masa aktif telah berakhir atau dinonaktifkan.');
          return;
        }
        state.license.expiresAt = data.expiresAt;
        state.license.serverOffsetMs = data.serverNow - Date.now();
      } catch (_) {
        // Temporary network hiccup; local countdown continues using synced offset
      }
    }, LICENSE_CHECK_INTERVAL_MS);
  }

  function enterAdminMode(adminToken) {
    state.role = 'admin';
    state.adminToken = adminToken;
    state.license = null;
    try {
      sessionStorage.setItem(ADMIN_SESSION_KEY, adminToken);
      localStorage.removeItem(ACTIVE_CODE_KEY);
    } catch (_) {}

    document.getElementById('licenseGate').classList.remove('open');
    document.getElementById('rentalPill').style.display = 'inline-flex';
    document.getElementById('rentalCountdown').textContent = 'Admin';
    document.getElementById('btnOpenAdminModal').style.display = 'inline-block';
    document.getElementById('btnSwitchCode').style.display = 'inline-block';
  }

  async function apiAdmin(url, options = {}) {
    if (state.role !== 'admin' || !state.adminToken) {
      throw new Error('Akses khusus admin.');
    }
    const headers = Object.assign(
      { 'Content-Type': 'application/json', 'X-Admin-Token': state.adminToken },
      options.headers || {}
    );
    const res = await fetch(url, { ...options, headers });
    const data = await res.json();
    if (res.status === 401) {
      try {
        sessionStorage.removeItem(ADMIN_SESSION_KEY);
      } catch (_) {}
      showLicenseGate('Sesi admin berakhir. Silakan login kembali.');
      throw new Error('Unauthorized');
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Permintaan gagal.');
    }
    return data;
  }

  async function fetchAdminLicenses() {
    const data = await apiAdmin('/api/admin/licenses');
    state.adminMode = data.mode || 'file';
    state.adminLicenses =
      state.adminMode === 'stateless' ? getAdminLocalCodes() : data.licenses || [];
    state.adminServerOffsetMs = (data.serverNow || Date.now()) - Date.now();
    renderAdminTable();
  }

  async function runAdminAction(code, action) {
    if (state.adminMode === 'stateless') {
      const arr = getAdminLocalCodes();
      const idx = arr.findIndex((i) => i.code === code);
      if (idx !== -1 && action === 'delete') {
        arr.splice(idx, 1);
        saveAdminLocalCodes(arr);
      }
      await fetchAdminLicenses();
      return;
    }
    await apiAdmin('/api/admin/licenses/action', {
      method: 'POST',
      body: JSON.stringify({ code, action }),
    });
    await fetchAdminLicenses();
  }

  function copyAdminText(text, btnEl, labelAfter = 'Tersalin!') {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        const prev = btnEl.textContent;
        btnEl.textContent = labelAfter;
        setTimeout(() => {
          btnEl.textContent = prev;
        }, 1300);
      })
      .catch(() => {});
  }

  function renderAdminTable() {
    const tbody = document.getElementById('adminLicensesBody');
    const filtered =
      state.adminFilter === 'all'
        ? state.adminLicenses
        : state.adminLicenses.filter((l) => l.status === state.adminFilter);

    document.getElementById('adminTotalCount').textContent = String(state.adminLicenses.length);

    if (filtered.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:18px;">Belum ada kode aktivasi.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    const serverNow = Date.now() + state.adminServerOffsetMs;
    for (const lic of filtered) {
      const tr = document.createElement('tr');
      let timeText = `${lic.days * 24} jam sejak login pertama`;
      if (lic.status === 'active' && lic.expiresAt) {
        const rem = Math.max(0, lic.expiresAt - serverNow);
        const startStr = lic.activatedAt
          ? new Date(lic.activatedAt).toLocaleString('id-ID', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '-';
        const endStr = new Date(lic.expiresAt).toLocaleString('id-ID', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
        timeText = `<strong>Sisa <span class="admin-rem" data-exp="${lic.expiresAt}">${formatDuration(rem)}</span></strong><br><span style="font-size:11px;">Mulai: ${startStr} • Habis: ${endStr}</span>`;
      } else if (lic.status === 'expired' && lic.expiresAt) {
        timeText = `Habis ${new Date(lic.expiresAt).toLocaleString('id-ID')}`;
      }

      tr.innerHTML = `
        <td><span class="code-chip">${lic.code}</span></td>
        <td><strong>${lic.days} Hari</strong></td>
        <td>${lic.note ? lic.note.replace(/</g, '&lt;') : '<span style="color:var(--muted);">-</span>'}</td>
        <td><span class="badge ${lic.status}">${STATUS_LABELS[lic.status] || lic.status}</span></td>
        <td style="font-size:12px; color:var(--muted);">${timeText}</td>
        <td><div class="actions-cell"></div></td>
      `;

      const actions = tr.querySelector('.actions-cell');

      const btnCopy = document.createElement('button');
      btnCopy.className = 'btn-link';
      btnCopy.type = 'button';
      btnCopy.textContent = 'Salin';
      btnCopy.onclick = () => copyAdminText(lic.code, btnCopy);
      actions.appendChild(btnCopy);

      const btnWA = document.createElement('button');
      btnWA.className = 'btn-link';
      btnWA.type = 'button';
      btnWA.textContent = 'Format WA';
      btnWA.onclick = () => {
        const msg =
          `Halo, berikut akses aplikasi LUMEYRA CINEMA (${lic.days} Hari / ${lic.days * 24} Jam):\n` +
          `Link: ${window.location.origin}\n` +
          `Kode Akses: ${lic.code}\n` +
          `(Masa aktif mulai dihitung saat kode pertama kali dipakai login)`;
        copyAdminText(msg, btnWA, 'Disalin!');
      };
      actions.appendChild(btnWA);

      if (lic.deviceId && lic.status === 'active') {
        const btnReset = document.createElement('button');
        btnReset.className = 'btn-link';
        btnReset.type = 'button';
        btnReset.textContent = 'Reset PC';
        btnReset.onclick = () => runAdminAction(lic.code, 'reset-device');
        actions.appendChild(btnReset);
      }

      if (lic.status === 'active' || lic.status === 'unused') {
        const btnRevoke = document.createElement('button');
        btnRevoke.className = 'btn-link';
        btnRevoke.type = 'button';
        btnRevoke.textContent = 'Blokir';
        btnRevoke.onclick = () => runAdminAction(lic.code, 'revoke');
        actions.appendChild(btnRevoke);
      } else if (lic.status === 'revoked') {
        const btnReactivate = document.createElement('button');
        btnReactivate.className = 'btn-link';
        btnReactivate.type = 'button';
        btnReactivate.textContent = 'Aktifkan';
        btnReactivate.onclick = () => runAdminAction(lic.code, 'reactivate');
        actions.appendChild(btnReactivate);
      }

      const btnDel = document.createElement('button');
      btnDel.className = 'btn-link';
      btnDel.type = 'button';
      btnDel.textContent = 'Hapus';
      btnDel.onclick = () => runAdminAction(lic.code, 'delete');
      actions.appendChild(btnDel);

      tbody.appendChild(tr);
    }
  }

  async function activateRentalCode(rawCode, isSilentRestore = false) {
    const clean = String(rawCode || '').trim();
    if (!clean) return false;
    const errEl = document.getElementById('licenseError');
    if (!isSilentRestore) errEl.textContent = '';

    try {
      const upper = clean.toUpperCase();
      const res = await fetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: clean,
          deviceId: state.deviceId,
          receipt: getSavedReceipt(upper),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (isSilentRestore) {
          try {
            localStorage.removeItem(ACTIVE_CODE_KEY);
          } catch (_) {}
        }
        showLicenseGate(isSilentRestore ? '' : data.error || 'Kode akses tidak valid.');
        return false;
      }

      if (data.role === 'admin') {
        enterAdminMode(data.adminToken);
        return true;
      }

      if (data.receipt) {
        saveReceipt(data.code, data.receipt);
      }

      state.role = 'renter';
      state.adminToken = '';
      state.license = {
        code: data.code,
        days: data.days,
        expiresAt: data.expiresAt,
        serverOffsetMs: data.serverNow - Date.now(),
      };
      try {
        localStorage.setItem(ACTIVE_CODE_KEY, data.code);
        sessionStorage.removeItem(ADMIN_SESSION_KEY);
      } catch (_) {}

      document.getElementById('licenseGate').classList.remove('open');
      document.getElementById('btnOpenAdminModal').style.display = 'none';
      document.getElementById('rentalPill').style.display = 'inline-flex';
      document.getElementById('btnSwitchCode').style.display = 'inline-block';
      startLicenseTimers();
      return true;
    } catch (_) {
      if (!isSilentRestore) {
        errEl.textContent = 'Gagal terhubung ke server login.';
      }
      return false;
    }
  }

  function setActivity(msg, isError = false) {
    const el = document.getElementById('activityMsg');
    el.textContent = msg;
    el.classList.toggle('error', isError);
  }

  function updateStageIdleVisibility() {
    const idleEl = document.getElementById('stageIdleAnim');
    const canvasEl = document.getElementById('previewCanvas');
    const hasVisual = Boolean(state.currentPhotoImg || state.customFrameImg);
    if (idleEl) idleEl.style.display = hasVisual ? 'none' : 'flex';
    if (canvasEl) canvasEl.style.display = hasVisual ? 'block' : 'none';

    const titleEl = document.getElementById('stageIdleTitle');
    const subEl = document.getElementById('stageIdleSub');
    if (titleEl && subEl) {
      if (state.isRunning) {
        titleEl.textContent = 'Kamera Aktif — Menunggu Foto';
        subEl.textContent = 'Setiap foto baru yang masuk ke folder PC akan otomatis diproses di sini.';
      } else {
        titleEl.textContent = 'Siap Memotret';
        subEl.textContent = 'Pilih Folder PC, Upload Frame, dan Folder Google Drive untuk mulai.';
      }
    }
  }

  function updateStatusUI() {
    const btn = document.getElementById('btnToggleAuto');
    const pill = document.getElementById('statusPill');
    const st = document.getElementById('statusText');
    const camPill = document.getElementById('brandCamPill');

    if (state.isRunning) {
      btn.classList.add('running');
      btn.textContent = 'Berhenti';
      pill.classList.add('live');
      if (camPill) camPill.classList.add('active');
      st.textContent = state.outDir ? 'Aktif -> Drive' : 'Preview Aktif';
    } else {
      btn.classList.remove('running');
      btn.textContent = 'Jalankan Otomatis';
      pill.classList.remove('live');
      if (camPill) camPill.classList.remove('active');
      st.textContent = 'Siaga';
    }
    updateDriveProgressUI();
    updateStageIdleVisibility();
  }

  function getImageDimensions(img) {
    return {
      w: img.naturalWidth || img.width || 0,
      h: img.naturalHeight || img.height || 0,
    };
  }

  function getCanvasSize(photoImg) {
    if (photoImg) {
      const { w: pw, h: ph } = getImageDimensions(photoImg);
      if (pw > 0 && ph > 0) {
        const maxSide = 2400;
        const scale = Math.min(1, maxSide / Math.max(pw, ph));
        return { w: Math.round(pw * scale), h: Math.round(ph * scale) };
      }
    }
    if (state.customFrameImg) {
      const { w: iw, h: ih } = getImageDimensions(state.customFrameImg);
      if (iw > 0 && ih > 0) {
        const maxSide = 2400;
        const scale = Math.min(1, maxSide / Math.max(iw, ih));
        return { w: Math.round(iw * scale), h: Math.round(ih * scale) };
      }
    }
    return { w: 1200, h: 800 };
  }

  function drawImageCover(targetCtx, img, x, y, w, h) {
    const { w: iw, h: ih } = getImageDimensions(img);
    if (!iw || !ih) return;
    const ir = iw / ih;
    const r = w / h;
    let sx, sy, sw, sh;
    if (ir > r) {
      sh = ih;
      sw = sh * r;
      sx = (iw - sw) / 2;
      sy = 0;
    } else {
      sw = iw;
      sh = sw / r;
      sx = 0;
      sy = (ih - sh) / 2;
    }
    targetCtx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  function prepareFrameOverlay(img) {
    const { w: iw, h: ih } = getImageDimensions(img);
    if (!iw || !ih) return { frame: img, autoCutout: false };

    const maxSide = 2400;
    const scale = Math.min(1, maxSide / Math.max(iw, ih));
    const fw = Math.round(iw * scale);
    const fh = Math.round(ih * scale);

    const tmp = document.createElement('canvas');
    tmp.width = fw;
    tmp.height = fh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(img, 0, 0, fw, fh);

    const imgData = tctx.getImageData(0, 0, fw, fh);
    const data = imgData.data;

    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) {
        return { frame: img, autoCutout: false };
      }
    }

    const cx = Math.floor(fw / 2);
    const cy = Math.floor(fh / 2);
    const cIdx = (cy * fw + cx) * 4;
    const r0 = data[cIdx];
    const g0 = data[cIdx + 1];
    const b0 = data[cIdx + 2];

    const total = fw * fh;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const startPos = cy * fw + cx;
    visited[startPos] = 1;
    queue[tail++] = startPos;

    while (head < tail) {
      const pos = queue[head++];
      const x = pos % fw;
      const y = (pos - x) / fw;

      const neighbors = [];
      if (x > 0) neighbors.push(pos - 1);
      if (x < fw - 1) neighbors.push(pos + 1);
      if (y > 0) neighbors.push(pos - fw);
      if (y < fh - 1) neighbors.push(pos + fw);

      for (let k = 0; k < neighbors.length; k++) {
        const nPos = neighbors[k];
        if (visited[nPos]) continue;
        const p = nPos * 4;
        const diff =
          Math.abs(data[p] - r0) +
          Math.abs(data[p + 1] - g0) +
          Math.abs(data[p + 2] - b0);
        if (diff <= 55) {
          visited[nPos] = 1;
          queue[tail++] = nPos;
        }
      }
    }

    if (tail < total * 0.15 || tail > total * 0.97) {
      return { frame: img, autoCutout: false };
    }

    for (let i = 0; i < tail; i++) {
      data[queue[i] * 4 + 3] = 0;
    }

    for (let i = 0; i < tail; i++) {
      const pos = queue[i];
      const x = pos % fw;
      const y = (pos - x) / fw;
      const adj = [
        x > 0 ? pos - 1 : -1,
        x < fw - 1 ? pos + 1 : -1,
        y > 0 ? pos - fw : -1,
        y < fh - 1 ? pos + fw : -1,
      ];
      for (let k = 0; k < 4; k++) {
        const aPos = adj[k];
        if (aPos >= 0 && !visited[aPos]) {
          data[aPos * 4 + 3] = Math.min(data[aPos * 4 + 3], 128);
        }
      }
    }

    tctx.putImageData(imgData, 0, 0);
    return { frame: tmp, autoCutout: true };
  }

  function renderToCanvas(targetCanvas, photoImg) {
    const { w, h } = getCanvasSize(photoImg);
    targetCanvas.width = w;
    targetCanvas.height = h;
    const c = targetCanvas.getContext('2d');
    c.clearRect(0, 0, w, h);

    c.fillStyle = '#FFFFFF';
    c.fillRect(0, 0, w, h);

    if (photoImg) {
      drawImageCover(c, photoImg, 0, 0, w, h);
    }

    if (state.customFrameImg) {
      c.drawImage(state.customFrameImg, 0, 0, w, h);
    }
  }

  function renderPreview() {
    renderToCanvas(canvas, state.currentPhotoImg);
    updateStageIdleVisibility();
  }

  function setCurrentPhoto(newImg) {
    const prev = state.currentPhotoImg;
    state.currentPhotoImg = newImg;
    renderPreview();
    if (prev && prev !== newImg && typeof prev.close === 'function') {
      prev.close();
    }
  }

  function makeThumbUrl(photoImg) {
    const { w: iw, h: ih } = getImageDimensions(photoImg);
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 180;
    thumbCanvas.height = Math.round((ih / iw) * 180) || 120;
    thumbCanvas.getContext('2d').drawImage(photoImg, 0, 0, thumbCanvas.width, thumbCanvas.height);
    return thumbCanvas.toDataURL('image/jpeg', 0.72);
  }

  function updateActiveThumbClass() {
    const container = document.getElementById('thumbsContainer');
    container.querySelectorAll('.thumb').forEach((el) => {
      el.classList.toggle('active', el.dataset.id === state.currentPhotoId);
    });
  }

  function getThumbStatusInfo(fileName) {
    if (state.uploadingFiles.has(fileName)) {
      return { text: 'Mengirim...', cls: 'sending' };
    }
    if (state.syncedFiles.has(fileName)) {
      return { text: '✓ Drive', cls: 'done' };
    }
    if (state.failedUploadFiles.has(fileName)) {
      return { text: '! Gagal', cls: 'fail' };
    }
    return { text: state.outDir ? 'Menunggu' : 'Preview', cls: '' };
  }

  function updateThumbStatus(fileName) {
    const container = document.getElementById('thumbsContainer');
    container.querySelectorAll('.thumb').forEach((el) => {
      if (el.dataset.file !== fileName) return;
      const badge = el.querySelector('.thumb-status');
      if (!badge) return;
      const info = getThumbStatusInfo(fileName);
      badge.textContent = info.text;
      badge.className = 'thumb-status' + (info.cls ? ` ${info.cls}` : '');
    });
  }

  function updateDriveProgressUI(detailMsg = null) {
    const stateEl = document.getElementById('driveUploadStateText');
    const countEl = document.getElementById('driveUploadCount');
    const fillEl = document.getElementById('driveProgressFill');
    const detailEl = document.getElementById('driveUploadDetail');

    const total = Math.max(state.totalIncomingEligible, state.syncedFiles.size);
    const synced = state.syncedFiles.size;
    const uploading = state.uploadingFiles.size;

    if (!state.outDir) {
      stateEl.textContent = 'Menunggu folder Drive';
      countEl.textContent = `0 / ${total}`;
      fillEl.style.width = '0%';
      fillEl.classList.remove('done');
      if (detailMsg !== null) detailEl.textContent = detailMsg;
      return;
    }

    const pct = total > 0 ? Math.min(100, Math.round((synced / total) * 100)) : 0;
    countEl.textContent = `${synced} / ${total}`;
    fillEl.style.width = `${pct}%`;

    if (uploading > 0) {
      stateEl.textContent = `Mengirim ke Drive (${uploading})...`;
      fillEl.classList.remove('done');
    } else if (total > 0 && synced >= total) {
      stateEl.textContent = 'Semua tersimpan ke Drive';
      fillEl.classList.add('done');
    } else if (synced > 0) {
      stateEl.textContent = `Sinkronisasi Drive (${pct}%)`;
      fillEl.classList.remove('done');
    } else {
      stateEl.textContent = state.isRunning ? 'Menunggu foto masuk...' : 'Siap kirim ke Drive';
      fillEl.classList.remove('done');
    }

    if (detailMsg !== null) {
      detailEl.textContent = detailMsg;
    }
  }

  function addHistoryItem(file, origImg, label, baseName) {
    const container = document.getElementById('thumbsContainer');
    const empty = container.querySelector('.empty-strip');
    if (empty) empty.remove();

    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const origUrl = URL.createObjectURL(file);
    const thumbUrl = makeThumbUrl(origImg);
    const statusInfo = getThumbStatusInfo(label);

    const item = { id, label, baseName, origUrl, thumbUrl };
    state.currentPhotoId = id;
    state.history.unshift(item);

    const div = document.createElement('div');
    div.className = 'thumb active';
    div.dataset.id = id;
    div.dataset.file = label;
    div.title = label;
    div.innerHTML = `<img src="${thumbUrl}" alt="${label}" /><span class="thumb-status ${statusInfo.cls}">${statusInfo.text}</span>`;
    div.onclick = () => {
      const img = new Image();
      img.onload = () => {
        state.currentPhotoName = item.label;
        state.currentPhotoId = item.id;
        setCurrentPhoto(img);
        updateActiveThumbClass();
        setActivity(`Menampilkan ${item.label}`);
      };
      img.src = item.origUrl;
    };
    container.prepend(div);

    while (state.history.length > MAX_HISTORY) {
      const removed = state.history.pop();
      if (removed && removed.origUrl) {
        URL.revokeObjectURL(removed.origUrl);
      }
      if (container.lastElementChild) {
        container.lastElementChild.remove();
      }
    }

    updateActiveThumbClass();
    document.getElementById('stripInfo').textContent = `${state.history.length} foto tersimpan`;
  }

  async function saveCanvasToOutput(targetCanvas, filename) {
    if (!state.outDir) return false;
    try {
      const lower = filename.toLowerCase();
      const mime = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg';
      const blob = await new Promise((res) =>
        targetCanvas.toBlob(res, mime, mime === 'image/png' ? undefined : 0.92)
      );
      if (!blob) return false;
      const fh = await state.outDir.getFileHandle(filename, { create: true });
      const writable = await fh.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      setActivity(`Gagal menyimpan ke Google Drive: ${err.message}`, true);
      return false;
    }
  }

  async function isFileCompleteInstant(file) {
    if (file.size < 64) return false;
    const name = file.name.toLowerCase();

    if (/\.jpe?g$/.test(name)) {
      const tailLen = Math.min(256, file.size);
      const buf = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
      for (let i = buf.length - 2; i >= 0; i--) {
        if (buf[i] === 0xff && buf[i + 1] === 0xd9) return true;
      }
      return false;
    }

    if (name.endsWith('.png')) {
      const tailLen = Math.min(12, file.size);
      const buf = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
      for (let i = buf.length - 8; i >= 0; i--) {
        if (
          buf[i] === 0x49 &&
          buf[i + 1] === 0x45 &&
          buf[i + 2] === 0x4e &&
          buf[i + 3] === 0x44 &&
          buf[i + 4] === 0xae &&
          buf[i + 5] === 0x42 &&
          buf[i + 6] === 0x60 &&
          buf[i + 7] === 0x82
        ) {
          return true;
        }
      }
      return false;
    }

    if (name.endsWith('.webp') && file.size >= 12) {
      const head = new DataView(await file.slice(0, 12).arrayBuffer());
      const riffSize = head.getUint32(4, true);
      return file.size >= riffSize + 8;
    }

    return true;
  }

  async function decodeFileFast(file) {
    if (typeof window.createImageBitmap === 'function') {
      try {
        return await window.createImageBitmap(file);
      } catch (_) {}
    }
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('File gambar belum siap dibaca.'));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function processTask(task, workerCanvas, token) {
    if (!state.isRunning || token !== state.runToken) {
      state.inFlightFiles.delete(task.entry.name);
      return;
    }
    const { entry, file, alreadyPreviewed } = task;
    const t0 = performance.now();
    try {
      const img = await decodeFileFast(file);
      state.pendingFiles.delete(entry.name);
      if (!state.isRunning || token !== state.runToken) {
        if (typeof img.close === 'function') img.close();
        return;
      }

      const baseName = entry.name.replace(/\.[^.]+$/, '');
      renderToCanvas(workerCanvas, img);

      let saved = false;
      const outName = entry.name;
      if (
        state.outDir &&
        !state.syncedFiles.has(entry.name) &&
        !state.existingOutputNames.has(outName)
      ) {
        state.uploadingFiles.add(entry.name);
        state.failedUploadFiles.delete(entry.name);
        updateThumbStatus(entry.name);
        updateDriveProgressUI(`Mengirim ${outName} ke Google Drive...`);

        saved = await saveCanvasToOutput(workerCanvas, outName);
        state.uploadingFiles.delete(entry.name);
        if (saved) {
          state.syncedFiles.add(entry.name);
          state.existingOutputNames.add(outName);
        } else {
          state.failedUploadFiles.add(entry.name);
        }
        updateThumbStatus(entry.name);
      } else if (state.outDir && state.existingOutputNames.has(outName)) {
        state.syncedFiles.add(entry.name);
        updateThumbStatus(entry.name);
      }

      if (!alreadyPreviewed) {
        state.previewedFiles.add(entry.name);
        state.processed++;
        document.getElementById('processedCount').textContent = `${state.processed} diproses`;
        addHistoryItem(file, img, entry.name, baseName);
      }

      state.currentPhotoName = entry.name;
      setCurrentPhoto(img);

      const ms = Math.max(1, Math.round(performance.now() - t0));
      if (saved) {
        setActivity(`Terkirim (${ms} ms) -> Google Drive: ${outName}`);
        updateDriveProgressUI(`✓ Tersimpan ${outName} (${ms} ms)`);
      } else if (state.outDir && state.failedUploadFiles.has(entry.name)) {
        updateDriveProgressUI(`! Gagal menyimpan ${outName}`);
      } else if (state.outDir && state.syncedFiles.has(entry.name)) {
        updateDriveProgressUI(`✓ Sudah ada di Drive: ${outName}`);
      } else {
        setActivity(`Preview (${ms} ms): ${entry.name}`);
        updateDriveProgressUI(`Preview siap (pilih Folder Google Drive untuk kirim)`);
      }
    } catch (_) {
      const prev = state.pendingFiles.get(entry.name);
      const retries = (prev ? prev.retries : 0) + 1;
      if (retries >= 5) {
        state.failedFiles.add(entry.name);
        state.pendingFiles.delete(entry.name);
        setActivity(`Lewati file tidak terbaca: ${entry.name}`, true);
      } else {
        state.pendingFiles.set(entry.name, {
          size: file.size,
          lastModified: file.lastModified,
          retries,
        });
      }
    } finally {
      state.inFlightFiles.delete(entry.name);
    }
  }

  function isValidIncomingImageName(name) {
    if (!/\.(jpe?g|png|webp)$/i.test(name)) return false;
    if (/^[.~]/.test(name) || /\.tmp/i.test(name)) return false;
    return true;
  }

  async function refreshExistingOutputNames() {
    state.existingOutputNames.clear();
    if (!state.outDir) return;
    try {
      for await (const entry of state.outDir.values()) {
        if (entry.kind === 'file') {
          state.existingOutputNames.add(entry.name);
        }
      }
    } catch (_) {}
  }

  async function countIncomingFilesOnly() {
    if (!state.inDir) return;
    let count = 0;
    for await (const entry of state.inDir.values()) {
      if (entry.kind === 'file' && isValidIncomingImageName(entry.name)) {
        count++;
      }
    }
    state.totalIncomingEligible = count;
    document.getElementById('inCount').textContent = `${count} file`;
    updateDriveProgressUI();
  }

  async function processIncomingFolder(token) {
    if (!state.inDir || !state.isRunning || token !== state.runToken) return 0;
    state.isScanning = true;
    let processedCount = 0;
    try {
      let count = 0;
      const readyBatch = [];

      for await (const entry of state.inDir.values()) {
        if (!state.isRunning || token !== state.runToken) break;
        if (entry.kind !== 'file') continue;
        if (!isValidIncomingImageName(entry.name)) continue;
        count++;

        if (state.failedFiles.has(entry.name)) continue;
        if (state.inFlightFiles.has(entry.name)) continue;

        const expectedOutName = entry.name;
        const alreadyPreviewed = state.previewedFiles.has(entry.name);
        const alreadySynced =
          !state.outDir ||
          state.syncedFiles.has(entry.name) ||
          state.existingOutputNames.has(expectedOutName);
        if (alreadyPreviewed && alreadySynced) continue;

        let file;
        let completeByHeader = false;
        try {
          file = await entry.getFile();
          if (file.size === 0) continue;
          completeByHeader = await isFileCompleteInstant(file);
        } catch (_) {
          // Transient Windows OS lock while camera/Explorer writes file; retry on next tick
          state.pendingFiles.set(entry.name, {
            size: -1,
            lastModified: 0,
            retries: 0,
          });
          continue;
        }

        if (!completeByHeader) {
          const prev = state.pendingFiles.get(entry.name);
          if (!prev || prev.size !== file.size || prev.lastModified !== file.lastModified) {
            state.pendingFiles.set(entry.name, {
              size: file.size,
              lastModified: file.lastModified,
              retries: prev ? prev.retries : 0,
            });
            continue;
          }
        }

        state.inFlightFiles.add(entry.name);
        readyBatch.push({ entry, file, alreadyPreviewed });
      }

      state.totalIncomingEligible = count;
      document.getElementById('inCount').textContent = `${count} file`;
      updateDriveProgressUI();

      if (readyBatch.length > 0 && state.isRunning && token === state.runToken) {
        processedCount = readyBatch.length;
        let idx = 0;
        const workerCount = Math.min(WORKER_CONCURRENCY, readyBatch.length);
        const workers = Array.from({ length: workerCount }, async (_, wIdx) => {
          const wCanvas = exportCanvasPool[wIdx];
          while (idx < readyBatch.length && state.isRunning && token === state.runToken) {
            const task = readyBatch[idx++];
            await processTask(task, wCanvas, token);
          }
        });
        await Promise.all(workers);
      }
    } finally {
      state.isScanning = false;
    }
    return processedCount;
  }

  function wakeLoop() {
    if (state.loopTimer) {
      clearTimeout(state.loopTimer);
      state.loopTimer = null;
    }
    if (state.wakeResolve) {
      const resolve = state.wakeResolve;
      state.wakeResolve = null;
      resolve();
    }
  }

  function waitNextCycle(ms) {
    return new Promise((resolve) => {
      state.wakeResolve = resolve;
      state.loopTimer = setTimeout(() => {
        state.loopTimer = null;
        if (state.wakeResolve === resolve) {
          state.wakeResolve = null;
          resolve();
        }
      }, ms);
    });
  }

  async function runRealtimeLoop(token) {
    while (state.isRunning && token === state.runToken) {
      let batchSize = 0;
      try {
        batchSize = await processIncomingFolder(token);
      } catch (err) {
        setActivity(`Menunggu akses folder: ${err && err.message ? err.message : 'coba ulang'}`, true);
      }
      if (!state.isRunning || token !== state.runToken) break;
      if (batchSize > 0) continue;
      const delay =
        state.pendingFiles.size > 0
          ? PENDING_RETRY_MS
          : state.observerActive
            ? OBSERVER_SWEEP_MS
            : POLL_MS;
      await waitNextCycle(delay);
    }
  }

  async function startObserverIfSupported() {
    stopObserver();
    if (!state.inDir || typeof window.FileSystemObserver !== 'function') {
      state.observerActive = false;
      updateStatusUI();
      return;
    }
    try {
      state.fsObserver = new window.FileSystemObserver(() => {
        if (state.isRunning) wakeLoop();
      });
      await state.fsObserver.observe(state.inDir);
      state.observerActive = true;
      updateStatusUI();
    } catch (_) {
      state.observerActive = false;
      state.fsObserver = null;
      updateStatusUI();
    }
  }

  function stopObserver() {
    if (state.fsObserver) {
      try {
        state.fsObserver.disconnect();
      } catch (_) {}
      state.fsObserver = null;
    }
    state.observerActive = false;
  }

  async function startMonitoring() {
    if (!hasValidAccess()) {
      showLicenseGate('Masukkan kode akses terlebih dahulu.');
      return;
    }
    if (!state.inDir) {
      alert('Pilih dulu Folder dari PC (Langkah 1).');
      return;
    }
    if (state.isRunning || state.isStarting) return;
    state.isStarting = true;

    try {
      if (state.outDir && typeof state.outDir.requestPermission === 'function') {
        const perm = await state.outDir.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted') {
          const req = await state.outDir.requestPermission({ mode: 'readwrite' });
          if (req !== 'granted') {
            alert('Izin tulis ke Folder Google Drive diperlukan.');
            return;
          }
        }
      }

      await refreshExistingOutputNames();

      state.runToken++;
      const token = state.runToken;
      state.isRunning = true;
      await startObserverIfSupported();
      updateStatusUI();
      setActivity(
        state.outDir
          ? `Berjalan otomatis: ${state.inDir.name} -> Google Drive (${state.outDir.name})`
          : `Preview otomatis aktif: ${state.inDir.name}`
      );
      runRealtimeLoop(token);
    } finally {
      state.isStarting = false;
    }
  }

  function stopMonitoring() {
    state.isRunning = false;
    state.runToken++;
    wakeLoop();
    stopObserver();
    updateStatusUI();
    setActivity('Dihentikan. Klik Jalankan Otomatis untuk mulai lagi.');
  }

  function bindEvents() {
    const EYE_OPEN_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
    const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.8 21.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 7 11 7a21.8 21.8 0 0 1-3.16 4.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

    document.getElementById('btnToggleCodeVis').onclick = () => {
      const input = document.getElementById('licenseCodeInput');
      const btn = document.getElementById('btnToggleCodeVis');
      if (input.type === 'password') {
        input.type = 'text';
        btn.innerHTML = EYE_OFF_SVG;
        btn.setAttribute('aria-label', 'Sembunyikan kode');
      } else {
        input.type = 'password';
        btn.innerHTML = EYE_OPEN_SVG;
        btn.setAttribute('aria-label', 'Tampilkan kode');
      }
    };

    document.getElementById('licenseForm').onsubmit = async (e) => {
      e.preventDefault();
      const input = document.getElementById('licenseCodeInput');
      const btn = document.getElementById('btnActivateLicense');
      btn.disabled = true;
      btn.textContent = 'Memeriksa...';
      await activateRentalCode(input.value, false);
      btn.disabled = false;
      btn.textContent = 'Login';
    };

    document.getElementById('btnSwitchCode').onclick = () => {
      try {
        localStorage.removeItem(ACTIVE_CODE_KEY);
        sessionStorage.removeItem(ADMIN_SESSION_KEY);
      } catch (_) {}
      document.getElementById('licenseCodeInput').value = '';
      showLicenseGate('');
    };

    document.getElementById('btnOpenAdminModal').onclick = async () => {
      if (state.role !== 'admin') return;
      document.getElementById('adminGenResult').textContent = '';
      document.getElementById('adminModal').classList.add('open');
      if (state.adminModalTimer) clearInterval(state.adminModalTimer);
      state.adminModalTimer = setInterval(() => {
        const nowSrv = Date.now() + state.adminServerOffsetMs;
        document.querySelectorAll('#adminLicensesBody .admin-rem').forEach((el) => {
          const exp = Number(el.dataset.exp || 0);
          el.textContent = formatDuration(Math.max(0, exp - nowSrv));
        });
      }, 1000);
      try {
        await fetchAdminLicenses();
      } catch (_) {}
    };

    document.getElementById('btnCloseAdminModal').onclick = () => {
      if (state.adminModalTimer) {
        clearInterval(state.adminModalTimer);
        state.adminModalTimer = null;
      }
      document.getElementById('adminModal').classList.remove('open');
    };

    document.querySelectorAll('#adminDurationGrid [data-days]').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#adminDurationGrid [data-days]').forEach((b) =>
          b.classList.remove('active')
        );
        btn.classList.add('active');
        state.adminSelectedDays = Number(btn.dataset.days);
      };
    });

    document.querySelectorAll('#adminFilterTabs [data-filter]').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#adminFilterTabs [data-filter]').forEach((b) =>
          b.classList.remove('active')
        );
        btn.classList.add('active');
        state.adminFilter = btn.dataset.filter;
        renderAdminTable();
      };
    });

    document.getElementById('btnAdminGenerate').onclick = async () => {
      if (state.role !== 'admin') return;
      const count = Number(document.getElementById('adminCodeCount').value) || 1;
      const note = document.getElementById('adminCodeNote').value.trim();
      const resEl = document.getElementById('adminGenResult');
      resEl.textContent = '';
      try {
        const data = await apiAdmin('/api/admin/licenses', {
          method: 'POST',
          body: JSON.stringify({
            days: state.adminSelectedDays,
            count,
            note,
          }),
        });
        const codes = data.created.map((c) => c.code).join(', ');
        if (data.mode === 'stateless') {
          const existingLocal = getAdminLocalCodes();
          saveAdminLocalCodes([...data.created, ...existingLocal]);
        }
        resEl.textContent = `Kode berhasil dibuat (${state.adminSelectedDays} Hari): ${codes}`;
        document.getElementById('adminCodeNote').value = '';
        await fetchAdminLicenses();
      } catch (err) {
        alert(err.message);
      }
    };

    document.getElementById('btnPickIn').onclick = async () => {
      if (!window.showDirectoryPicker) {
        alert('Gunakan Chrome atau Edge melalui http://localhost:4173 atau HTTPS.');
        return;
      }
      try {
        const pickedIn = await window.showDirectoryPicker({ mode: 'read' });
        if (
          state.outDir &&
          typeof pickedIn.isSameEntry === 'function' &&
          (await pickedIn.isSameEntry(state.outDir))
        ) {
          alert('Folder PC tidak boleh sama dengan Folder Google Drive agar foto asli tidak tertimpa.');
          return;
        }
        state.inDir = pickedIn;
        state.previewedFiles.clear();
        state.syncedFiles.clear();
        state.uploadingFiles.clear();
        state.failedUploadFiles.clear();
        state.inFlightFiles.clear();
        state.pendingFiles.clear();
        state.failedFiles.clear();
        state.processed = 0;
        document.getElementById('processedCount').textContent = '0 diproses';
        for (const h of state.history) {
          if (h.origUrl) URL.revokeObjectURL(h.origUrl);
        }
        state.history = [];
        state.currentPhotoId = null;
        state.currentPhotoName = 'HASIL_FRAME.jpg';
        setCurrentPhoto(null);
        document.getElementById('thumbsContainer').innerHTML =
          '<div class="empty-strip">Belum ada foto yang diproses. Pilih folder PC, upload frame, dan pilih folder Google Drive untuk langsung berjalan otomatis.</div>';
        document.getElementById('stripInfo').textContent = 'Menunggu foto pertama';
        document.getElementById('inPath').textContent = `Folder: ${state.inDir.name}`;
        document.getElementById('btnPickIn').classList.add('ready');
        await countIncomingFilesOnly();
        if (state.isRunning) {
          await startObserverIfSupported();
          wakeLoop();
        } else {
          setActivity(`Folder PC dipilih: ${state.inDir.name}. Klik Jalankan Otomatis saat siap.`);
        }
      } catch (_) {}
    };

    document.getElementById('btnUploadFrame').onclick = () =>
      document.getElementById('frameFileInput').click();

    document.getElementById('frameFileInput').onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const { frame, autoCutout } = prepareFrameOverlay(img);
          state.customFrameImg = frame;
          document.getElementById('btnUploadFrame').classList.add('ready');
          document.getElementById('btnClearFrame').style.display = 'inline-block';
          document.getElementById('frameLabel').textContent = 'Siap';
          document.getElementById('frameSub').textContent = f.name;
          renderPreview();
          setActivity(
            autoCutout
              ? `Frame dimuat (tengah otomatis transparan): ${f.name}`
              : `Frame dimuat: ${f.name}`
          );
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(f);
      e.target.value = '';
    };

    document.getElementById('btnClearFrame').onclick = () => {
      state.customFrameImg = null;
      document.getElementById('btnUploadFrame').classList.remove('ready');
      document.getElementById('btnClearFrame').style.display = 'none';
      document.getElementById('frameLabel').textContent = 'Belum ada';
      document.getElementById('frameSub').textContent = 'Pilih file frame dari PC';
      renderPreview();
    };

    document.getElementById('btnPickOut').onclick = async () => {
      if (!window.showDirectoryPicker) {
        alert('Gunakan Chrome atau Edge melalui http://localhost:4173 atau HTTPS.');
        return;
      }
      try {
        const pickedOut = await window.showDirectoryPicker({ mode: 'readwrite' });
        if (
          state.inDir &&
          typeof state.inDir.isSameEntry === 'function' &&
          (await state.inDir.isSameEntry(pickedOut))
        ) {
          alert('Folder Google Drive tidak boleh sama dengan Folder PC agar foto asli tidak tertimpa.');
          return;
        }
        state.outDir = pickedOut;
        state.syncedFiles.clear();
        state.uploadingFiles.clear();
        state.failedUploadFiles.clear();
        await refreshExistingOutputNames();
        document.getElementById('outStatusBadge').textContent = 'Siap';
        document.getElementById('outPath').textContent = `Drive: ${state.outDir.name}`;
        document.getElementById('btnPickOut').classList.add('ready');
        state.history.forEach((h) => updateThumbStatus(h.label));
        updateStatusUI();
        updateDriveProgressUI(`Folder Drive siap: ${state.outDir.name}`);
        if (state.isRunning) {
          wakeLoop();
        } else {
          setActivity(`Folder Google Drive siap: ${state.outDir.name}. Klik Jalankan Otomatis untuk mulai.`);
        }
      } catch (_) {}
    };

    document.getElementById('btnToggleAuto').onclick = () => {
      if (state.isRunning) {
        stopMonitoring();
      } else {
        startMonitoring();
      }
    };

    document.getElementById('btnDownloadPreview').onclick = () => {
      if (!state.currentPhotoImg && !state.customFrameImg) {
        alert('Belum ada foto atau frame untuk diunduh.');
        return;
      }
      const outName = state.currentPhotoName || 'HASIL_FRAME.jpg';
      const lower = outName.toLowerCase();
      const mime = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg';
      const a = document.createElement('a');
      a.download = outName;
      a.href = mime === 'image/png' ? canvas.toDataURL(mime) : canvas.toDataURL(mime, 0.92);
      a.click();
    };

    window.addEventListener('focus', () => {
      if (state.isRunning) wakeLoop();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.isRunning) wakeLoop();
    });
  }

  // Init
  state.deviceId = getOrCreateDeviceId();
  document.getElementById('brandLogoContainer').innerHTML = makeLogoSvg('lumGoldBrand');
  document.getElementById('gateLogoContainer').innerHTML = makeLogoSvg('lumGoldGate');
  const adminModalLogoEl = document.getElementById('adminModalLogo');
  if (adminModalLogoEl) adminModalLogoEl.innerHTML = makeLogoSvg('lumGoldAdminModal');
  if (!window.showDirectoryPicker || !window.isSecureContext) {
    document.getElementById('contextBanner').classList.add('show');
  }
  updateStatusUI();
  bindEvents();
  renderPreview();

  let savedAdminToken = '';
  let savedCode = '';
  try {
    savedAdminToken = sessionStorage.getItem(ADMIN_SESSION_KEY) || '';
    savedCode = localStorage.getItem(ACTIVE_CODE_KEY) || '';
  } catch (_) {}

  if (savedAdminToken) {
    enterAdminMode(savedAdminToken);
    fetchAdminLicenses().catch(() => {});
  } else if (savedCode) {
    activateRentalCode(savedCode, true);
  }
})();

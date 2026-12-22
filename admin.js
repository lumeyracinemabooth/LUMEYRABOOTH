(function () {
  'use strict';

  const DEFAULT_LOGO_SVG = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 220" width="520" height="220">
      <defs>
        <linearGradient id="lumGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#D4B26A"/>
          <stop offset="45%" stop-color="#B08A3E"/>
          <stop offset="100%" stop-color="#8A6929"/>
        </linearGradient>
      </defs>
      <path d="M210 96 C235 88, 260 56, 255 30 C252 14, 232 16, 224 38 L206 118 C196 142, 178 140, 172 126 C166 112, 184 102, 202 108 C222 115, 254 134, 276 130 C288 128, 298 119, 304 112"
            fill="none" stroke="url(#lumGold)" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
      <g transform="translate(274, 72)">
        <circle cx="0" cy="0" r="29" fill="none" stroke="url(#lumGold)" stroke-width="3.2"/>
        <circle cx="0" cy="0" r="24" fill="none" stroke="url(#lumGold)" stroke-width="1"/>
        <path d="M0 -24 L11 -6 M21 -12 L6 4 M21 12 L1 12 M0 24 L-11 6 M-21 12 L-6 -4 M-21 -12 L-1 -12"
              stroke="url(#lumGold)" stroke-width="2.2" stroke-linecap="round"/>
        <circle cx="0" cy="0" r="9.5" fill="#1B1E23"/>
      </g>
      <text x="260" y="190" text-anchor="middle" fill="url(#lumGold)"
            font-family="Cinzel, Georgia, serif" font-size="40" font-weight="500" letter-spacing="4">LUMEYRA CINEMA</text>
    </svg>
  `;

  const ADMIN_TOKEN_KEY = 'lumeyra_admin_token_v1';
  const ADMIN_LOCAL_CODES_KEY = 'lumeyra_admin_local_codes_v1';

  const state = {
    token: '',
    mode: 'file',
    selectedDays: 1,
    filter: 'all',
    licenses: [],
    serverNow: Date.now(),
  };

  function getLocalCodes() {
    try {
      const arr = JSON.parse(localStorage.getItem(ADMIN_LOCAL_CODES_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveLocalCodes(arr) {
    try {
      localStorage.setItem(ADMIN_LOCAL_CODES_KEY, JSON.stringify(arr));
    } catch (_) {}
  }

  const STATUS_LABELS = {
    unused: 'Belum Dipakai',
    active: 'Aktif',
    expired: 'Habis',
    revoked: 'Diblokir',
  };

  function formatRemaining(ms) {
    const totalMin = Math.max(0, Math.floor(ms / 60000));
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    if (d > 0) return `${d}h ${h}j ${m}m`;
    return `${h}j ${m}m`;
  }

  function showLogin(msg = '') {
    state.token = '';
    try {
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    } catch (_) {}
    document.getElementById('adminLoginCard').style.display = 'flex';
    document.getElementById('adminDashboard').style.display = 'none';
    document.getElementById('btnAdminLogout').style.display = 'none';
    document.getElementById('adminLoginError').textContent = msg;
  }

  function showDashboard() {
    document.getElementById('adminLoginCard').style.display = 'none';
    document.getElementById('adminDashboard').style.display = 'flex';
    document.getElementById('btnAdminLogout').style.display = 'inline-block';
  }

  async function apiAdmin(url, options = {}) {
    const headers = Object.assign(
      { 'Content-Type': 'application/json', 'X-Admin-Token': state.token },
      options.headers || {}
    );
    const res = await fetch(url, { ...options, headers });
    const data = await res.json();
    if (res.status === 401) {
      showLogin(data.error || 'Sesi berakhir, silakan masuk kembali.');
      throw new Error('Unauthorized');
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Permintaan gagal.');
    }
    return data;
  }

  async function fetchLicenses() {
    const data = await apiAdmin('/api/admin/licenses');
    state.mode = data.mode || 'file';
    state.licenses = state.mode === 'stateless' ? getLocalCodes() : data.licenses || [];
    state.serverNow = data.serverNow || Date.now();
    renderTable();
  }

  async function runAction(code, action) {
    if (state.mode === 'stateless') {
      if (action === 'delete') {
        saveLocalCodes(getLocalCodes().filter((i) => i.code !== code));
      }
      await fetchLicenses();
      return;
    }
    await apiAdmin('/api/admin/licenses/action', {
      method: 'POST',
      body: JSON.stringify({ code, action }),
    });
    await fetchLicenses();
  }

  function copyText(text, btnEl, labelAfter = 'Tersalin!') {
    navigator.clipboard.writeText(text).then(() => {
      const prev = btnEl.textContent;
      btnEl.textContent = labelAfter;
      setTimeout(() => {
        btnEl.textContent = prev;
      }, 1300);
    }).catch(() => {});
  }

  function renderTable() {
    const tbody = document.getElementById('licensesTableBody');
    const filtered =
      state.filter === 'all'
        ? state.licenses
        : state.licenses.filter((l) => l.status === state.filter);

    document.getElementById('totalCodesCount').textContent = String(state.licenses.length);

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:20px;">Belum ada kode sewa untuk filter ini.</td></tr>`;
      return;
    }

    tbody.innerHTML = '';
    for (const lic of filtered) {
      const tr = document.createElement('tr');

      let timeText = `${lic.days * 24} jam saat diaktifkan`;
      if (lic.status === 'active' && lic.expiresAt) {
        const rem = Math.max(0, lic.expiresAt - state.serverNow);
        timeText = `Sisa ${formatRemaining(rem)} (${new Date(lic.expiresAt).toLocaleString('id-ID')})`;
      } else if (lic.status === 'expired' && lic.expiresAt) {
        timeText = `Berakhir ${new Date(lic.expiresAt).toLocaleString('id-ID')}`;
      }

      tr.innerHTML = `
        <td><span class="code-chip">${lic.code}</span></td>
        <td><strong>${lic.days} Hari</strong> (${lic.days * 24} jam)</td>
        <td>${lic.note ? lic.note.replace(/</g, '&lt;') : '<span style="color:var(--muted);">-</span>'}</td>
        <td><span class="badge ${lic.status}">${STATUS_LABELS[lic.status] || lic.status}</span></td>
        <td style="font-size:12px; color:var(--muted);">${timeText}</td>
        <td><div class="actions-cell"></div></td>
      `;

      const actionsCell = tr.querySelector('.actions-cell');

      const btnCopy = document.createElement('button');
      btnCopy.className = 'btn-link';
      btnCopy.type = 'button';
      btnCopy.textContent = 'Salin';
      btnCopy.onclick = () => copyText(lic.code, btnCopy);
      actionsCell.appendChild(btnCopy);

      const btnWA = document.createElement('button');
      btnWA.className = 'btn-link';
      btnWA.type = 'button';
      btnWA.textContent = 'Format WA';
      btnWA.onclick = () => {
        const msg =
          `Halo, berikut akses sewa LUMEYRA CINEMA (${lic.days} Hari / ${lic.days * 24} Jam):\n` +
          `Link: ${window.location.origin}\n` +
          `Kode Sewa: ${lic.code}\n` +
          `(Masa aktif mulai berjalan saat kode pertama kali diaktifkan)`;
        copyText(msg, btnWA, 'WA Disalin!');
      };
      actionsCell.appendChild(btnWA);

      if (lic.deviceId && lic.status === 'active') {
        const btnResetDev = document.createElement('button');
        btnResetDev.className = 'btn-link';
        btnResetDev.type = 'button';
        btnResetDev.textContent = 'Reset PC';
        btnResetDev.onclick = () => runAction(lic.code, 'reset-device');
        actionsCell.appendChild(btnResetDev);
      }

      if (lic.status === 'active' || lic.status === 'unused') {
        const btnRevoke = document.createElement('button');
        btnRevoke.className = 'btn-link';
        btnRevoke.type = 'button';
        btnRevoke.textContent = 'Blokir';
        btnRevoke.onclick = () => runAction(lic.code, 'revoke');
        actionsCell.appendChild(btnRevoke);
      } else if (lic.status === 'revoked') {
        const btnReactivate = document.createElement('button');
        btnReactivate.className = 'btn-link';
        btnReactivate.type = 'button';
        btnReactivate.textContent = 'Aktifkan Lagi';
        btnReactivate.onclick = () => runAction(lic.code, 'reactivate');
        actionsCell.appendChild(btnReactivate);
      }

      const btnDel = document.createElement('button');
      btnDel.className = 'btn-link';
      btnDel.type = 'button';
      btnDel.textContent = 'Hapus';
      btnDel.onclick = () => runAction(lic.code, 'delete');
      actionsCell.appendChild(btnDel);

      tbody.appendChild(tr);
    }
  }

  function bindEvents() {
    document.getElementById('adminLoginForm').onsubmit = async (e) => {
      e.preventDefault();
      const pass = document.getElementById('adminPassInput').value;
      const errEl = document.getElementById('adminLoginError');
      errEl.textContent = '';
      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pass }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          errEl.textContent = data.error || 'Gagal login.';
          return;
        }
        state.token = data.token;
        try {
          sessionStorage.setItem(ADMIN_TOKEN_KEY, state.token);
        } catch (_) {}
        showDashboard();
        await fetchLicenses();
      } catch (_) {
        errEl.textContent = 'Gagal terhubung ke server.';
      }
    };

    document.getElementById('btnAdminLogout').onclick = () => {
      showLogin('');
    };

    document.querySelectorAll('#durationGrid [data-days]').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#durationGrid [data-days]').forEach((b) =>
          b.classList.remove('active')
        );
        btn.classList.add('active');
        state.selectedDays = Number(btn.dataset.days);
      };
    });

    document.querySelectorAll('#filterTabs [data-filter]').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#filterTabs [data-filter]').forEach((b) =>
          b.classList.remove('active')
        );
        btn.classList.add('active');
        state.filter = btn.dataset.filter;
        renderTable();
      };
    });

    document.getElementById('btnGenerateCode').onclick = async () => {
      const count = Number(document.getElementById('codeCountInput').value) || 1;
      const note = document.getElementById('codeNoteInput').value.trim();
      const resEl = document.getElementById('genResult');
      resEl.textContent = '';
      try {
        const data = await apiAdmin('/api/admin/licenses', {
          method: 'POST',
          body: JSON.stringify({
            days: state.selectedDays,
            count,
            note,
          }),
        });
        const codes = data.created.map((c) => c.code).join(', ');
        if (data.mode === 'stateless') {
          saveLocalCodes([...data.created, ...getLocalCodes()]);
        }
        resEl.textContent = `Berhasil dibuat (${state.selectedDays} Hari): ${codes}`;
        document.getElementById('codeNoteInput').value = '';
        await fetchLicenses();
      } catch (err) {
        alert(err.message);
      }
    };
  }

  document.getElementById('adminLogoContainer').innerHTML = DEFAULT_LOGO_SVG;
  bindEvents();

  let savedToken = '';
  try {
    savedToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch (_) {}
  if (savedToken) {
    state.token = savedToken;
    showDashboard();
    fetchLicenses().catch(() => {});
  }
})();


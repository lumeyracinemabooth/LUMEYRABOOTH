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
        <circle cx="0" cy="0" r="9.5" fill="#FFFFFF"/>
      </g>
      <text x="260" y="190" text-anchor="middle" fill="url(#lumGold)"
            font-family="Cinzel, Georgia, serif" font-size="40" font-weight="500" letter-spacing="4">LUMEYRA CINEMA</text>
    </svg>
  `;

  const POLL_MS = 60;
  const OBSERVER_SWEEP_MS = 200;
  const PENDING_RETRY_MS = 25;
  const WORKER_CONCURRENCY = 4;
  const MAX_HISTORY = 24;

  const state = {
    inDir: null,
    outDir: null,
    previewedFiles: new Set(),
    syncedFiles: new Set(),
    inFlightFiles: new Set(),
    pendingFiles: new Map(),
    failedFiles: new Set(),
    isScanning: false,
    isRunning: false,
    runToken: 0,
    loopTimer: null,
    wakeResolve: null,
    fsObserver: null,
    observerActive: false,
    customFrameImg: null,
    currentPhotoImg: null,
    currentPhotoName: 'HASIL_FRAME',
    currentPhotoId: null,
    history: [],
    processed: 0,
    seqCounter: 0,
  };

  const canvas = document.getElementById('previewCanvas');
  const exportCanvasPool = Array.from({ length: WORKER_CONCURRENCY }, () =>
    document.createElement('canvas')
  );

  function setActivity(msg, isError = false) {
    const el = document.getElementById('activityMsg');
    el.textContent = msg;
    el.classList.toggle('error', isError);
  }

  function updateStatusUI() {
    const btn = document.getElementById('btnToggleAuto');
    const pill = document.getElementById('statusPill');
    const st = document.getElementById('statusText');

    if (state.isRunning) {
      btn.classList.add('running');
      btn.textContent = 'Berhenti';
      pill.classList.add('live');
      st.textContent = state.outDir ? 'Aktif -> Drive' : 'Preview Aktif';
    } else {
      btn.classList.remove('running');
      btn.textContent = 'Jalankan Otomatis';
      pill.classList.remove('live');
      st.textContent = 'Siaga';
    }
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

    const g = c.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#EFEAE2');
    g.addColorStop(1, '#DED5C7');
    c.fillStyle = g;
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

  function addHistoryItem(file, origImg, label, baseName) {
    const container = document.getElementById('thumbsContainer');
    const empty = container.querySelector('.empty-strip');
    if (empty) empty.remove();

    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const origUrl = URL.createObjectURL(file);
    const thumbUrl = makeThumbUrl(origImg);

    const item = { id, label, baseName, origUrl, thumbUrl };
    state.currentPhotoId = id;
    state.history.unshift(item);

    const div = document.createElement('div');
    div.className = 'thumb active';
    div.dataset.id = id;
    div.title = label;
    div.innerHTML = `<img src="${thumbUrl}" alt="${label}" />`;
    div.onclick = () => {
      const img = new Image();
      img.onload = () => {
        state.currentPhotoName = item.baseName;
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
      const blob = await new Promise((res) => targetCanvas.toBlob(res, 'image/jpeg', 0.92));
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
      const tailLen = Math.min(16, file.size);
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
      state.seqCounter++;
      const outName = `FRAME_${Date.now()}_${state.seqCounter}_${baseName}.jpg`;
      if (state.outDir && !state.syncedFiles.has(entry.name)) {
        saved = await saveCanvasToOutput(workerCanvas, outName);
        if (saved) state.syncedFiles.add(entry.name);
      }

      if (!alreadyPreviewed) {
        state.previewedFiles.add(entry.name);
        state.processed++;
        document.getElementById('processedCount').textContent = `${state.processed} diproses`;
        addHistoryItem(file, img, entry.name, baseName);
      }

      state.currentPhotoName = baseName;
      setCurrentPhoto(img);

      const ms = Math.max(1, Math.round(performance.now() - t0));
      if (saved) {
        setActivity(`Terkirim (${ms} ms) -> Google Drive: ${outName}`);
      } else {
        setActivity(`Preview (${ms} ms): ${entry.name}`);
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

  async function countIncomingFilesOnly() {
    if (!state.inDir) return;
    let count = 0;
    for await (const entry of state.inDir.values()) {
      if (entry.kind === 'file' && /\.(jpe?g|png|webp)$/i.test(entry.name)) {
        count++;
      }
    }
    document.getElementById('inCount').textContent = `${count} file`;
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
        if (!/\.(jpe?g|png|webp)$/i.test(entry.name)) continue;
        count++;

        if (state.failedFiles.has(entry.name)) continue;
        if (state.inFlightFiles.has(entry.name)) continue;

        const alreadyPreviewed = state.previewedFiles.has(entry.name);
        const alreadySynced = !state.outDir || state.syncedFiles.has(entry.name);
        if (alreadyPreviewed && alreadySynced) continue;

        const file = await entry.getFile();
        if (file.size === 0) continue;

        const completeByHeader = await isFileCompleteInstant(file);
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

      document.getElementById('inCount').textContent = `${count} file`;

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
      const batchSize = await processIncomingFolder(token);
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
    if (!state.inDir) {
      alert('Pilih dulu Folder dari PC (Langkah 1).');
      return;
    }
    if (state.isRunning) return;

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
    document.getElementById('btnPickIn').onclick = async () => {
      if (!window.showDirectoryPicker) {
        alert('Gunakan Chrome atau Edge melalui http://localhost:4173.');
        return;
      }
      try {
        state.inDir = await window.showDirectoryPicker({ mode: 'read' });
        state.previewedFiles.clear();
        state.syncedFiles.clear();
        state.inFlightFiles.clear();
        state.pendingFiles.clear();
        state.failedFiles.clear();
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
        alert('Gunakan Chrome atau Edge melalui http://localhost:4173.');
        return;
      }
      try {
        state.outDir = await window.showDirectoryPicker({ mode: 'readwrite' });
        state.syncedFiles.clear();
        document.getElementById('outStatusBadge').textContent = 'Siap';
        document.getElementById('outPath').textContent = `Drive: ${state.outDir.name}`;
        document.getElementById('btnPickOut').classList.add('ready');
        updateStatusUI();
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
      const a = document.createElement('a');
      a.download = `FRAME_${state.currentPhotoName}_${Date.now()}.jpg`;
      a.href = canvas.toDataURL('image/jpeg', 0.92);
      a.click();
    };
  }

  // Init
  document.getElementById('brandLogoContainer').innerHTML = DEFAULT_LOGO_SVG;
  if (!window.showDirectoryPicker || !window.isSecureContext) {
    document.getElementById('contextBanner').classList.add('show');
  }
  updateStatusUI();
  bindEvents();
  renderPreview();
})();

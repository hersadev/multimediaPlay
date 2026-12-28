const $ = (sel) => document.querySelector(sel);

const els = {
  form: $('#search-form'),
  url: $('#url'),
  searchBtn: $('#search-btn'),
  error: $('#error'),
  result: $('#result'),
  thumb: $('#thumb'),
  duration: $('#duration'),
  title: $('#title'),
  uploader: $('#uploader'),
  tabs: document.querySelectorAll('.tab'),
  audioOpts: $('#audio-opts'),
  videoOpts: $('#video-opts'),
  audioFormat: $('#audio-format'),
  videoQuality: $('#video-quality'),
  downloadBtn: $('#download-btn'),
  progress: $('#progress'),
  barFill: $('#bar-fill'),
  stage: $('#stage'),
  stats: $('#stats'),
};

const state = { url: null, type: 'audio', busy: false };

function showError(msg) {
  els.error.textContent = msg;
  els.error.hidden = !msg;
}

function formatDuration(sec) {
  if (!sec && sec !== 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? `${h}:` : '') + `${mm}:${String(s).padStart(2, '0')}`;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// ---------- Buscar ----------

els.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (state.busy) return;
  const url = els.url.value.trim();
  if (!url) return;

  showError('');
  els.result.hidden = true;
  els.searchBtn.disabled = true;
  els.searchBtn.classList.add('loading');

  try {
    const info = await api('/api/info', { url });
    if (info.isLive) throw new Error('No se pueden descargar emisiones en directo.');
    state.url = url;
    renderInfo(info);
  } catch (err) {
    showError(err.message);
  } finally {
    els.searchBtn.disabled = false;
    els.searchBtn.classList.remove('loading');
  }
});

function renderInfo(info) {
  els.thumb.src = info.thumbnail || '';
  els.thumb.alt = info.title || '';
  els.duration.textContent = formatDuration(info.duration);
  els.duration.hidden = !info.duration;
  els.title.textContent = info.title || 'Sin título';
  els.uploader.textContent = info.uploader || '';

  els.videoQuality.innerHTML = '';
  const best = new Option('La mejor disponible', 'best');
  els.videoQuality.add(best);
  for (const q of info.qualities || []) {
    const label = q === '2160' ? '4K (2160p)' : q === '1440' ? '2K (1440p)' : `${q}p`;
    els.videoQuality.add(new Option(label, q));
  }

  resetProgress();
  els.result.hidden = false;
}

// ---------- Pestañas ----------

els.tabs.forEach((tab) =>
  tab.addEventListener('click', () => {
    if (state.busy) return;
    state.type = tab.dataset.type;
    els.tabs.forEach((t) => {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
    });
    els.audioOpts.hidden = state.type !== 'audio';
    els.videoOpts.hidden = state.type !== 'video';
  }),
);

// ---------- Descargar ----------

function resetProgress() {
  els.progress.hidden = true;
  els.progress.classList.remove('processing');
  els.barFill.style.width = '0%';
  els.stage.textContent = 'Preparando…';
  els.stats.textContent = '';
}

function setBusy(busy) {
  state.busy = busy;
  els.downloadBtn.disabled = busy;
  els.searchBtn.disabled = busy;
  els.url.disabled = busy;
  els.downloadBtn.textContent = busy ? 'Descargando…' : 'Descargar';
}

els.downloadBtn.addEventListener('click', async () => {
  if (!state.url || state.busy) return;
  showError('');
  resetProgress();
  els.progress.hidden = false;
  setBusy(true);

  try {
    const { id } = await api('/api/download', {
      url: state.url,
      type: state.type,
      format: els.audioFormat.value,
      quality: els.videoQuality.value,
    });
    await followProgress(id, els);
    saveFile(id);
  } catch (err) {
    showError(err.message);
    resetProgress();
  } finally {
    setBusy(false);
  }
});

// Lanza la descarga del archivo terminado en el navegador.
function saveFile(id) {
  const a = document.createElement('a');
  a.href = `/api/file/${id}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ui: { progress, barFill, stage, stats } del panel que muestra el avance.
function followProgress(id, ui) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/progress/${id}`);
    es.onmessage = (ev) => {
      const job = JSON.parse(ev.data);
      ui.barFill.style.width = `${job.percent.toFixed(1)}%`;
      ui.stage.textContent = job.stage || '';
      ui.stats.textContent = [job.speed, job.eta && `quedan ${job.eta}`].filter(Boolean).join(' · ');
      ui.progress.classList.toggle('processing', job.status === 'processing');

      if (job.status === 'done') {
        es.close();
        ui.stats.textContent = job.fileName || '';
        resolve(job);
      } else if (job.status === 'error') {
        es.close();
        reject(new Error(job.error || 'El proceso ha fallado.'));
      }
    };
    es.onerror = () => {
      es.close();
      reject(new Error('Se perdió la conexión con el servidor.'));
    };
  });
}

// ---------- Herramientas (YouTube / Comprimir) ----------

const HERO_TEXT = {
  youtube: 'Pega un enlace de YouTube y elige si quieres el audio o el vídeo.',
  compress: 'Elige un vídeo de tu ordenador y te lo devolvemos ocupando menos.',
};

document.querySelectorAll('.mode').forEach((btn) =>
  btn.addEventListener('click', () => {
    if (state.busy || cstate.busy) return;
    const mode = btn.dataset.mode;
    document.querySelectorAll('.mode').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $('#youtube-panel').hidden = mode !== 'youtube';
    $('#compress-panel').hidden = mode !== 'compress';
    $('#hero-text').textContent = HERO_TEXT[mode];
  }),
);

// ---------- Comprimir vídeo ----------

const c = {
  drop: $('#drop'),
  file: $('#file'),
  error: $('#c-error'),
  card: $('#c-card'),
  video: $('#c-video'),
  duration: $('#c-duration'),
  name: $('#c-name'),
  size: $('#c-size'),
  change: $('#c-change'),
  level: $('#c-level'),
  targetOpts: $('#c-target-opts'),
  target: $('#c-target'),
  height: $('#c-height'),
  codec: $('#c-codec'),
  btn: $('#c-btn'),
  progress: $('#c-progress'),
  barFill: $('#c-bar-fill'),
  stage: $('#c-stage'),
  stats: $('#c-stats'),
  result: $('#c-result'),
};

const cstate = { file: null, previewUrl: null, busy: false };

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toLocaleString('es-ES', { maximumFractionDigits: i >= 2 ? 1 : 0 })} ${units[i]}`;
}

function showCError(msg) {
  c.error.textContent = msg;
  c.error.hidden = !msg;
}

function resetCProgress() {
  c.progress.hidden = true;
  c.progress.classList.remove('processing');
  c.barFill.style.width = '0%';
  c.stage.textContent = 'Preparando…';
  c.stats.textContent = '';
}

function pickFile(file) {
  if (!file || cstate.busy) return;
  if (file.type && !file.type.startsWith('video/')) {
    showCError('Eso no parece un vídeo.');
    return;
  }
  showCError('');
  cstate.file = file;
  if (cstate.previewUrl) URL.revokeObjectURL(cstate.previewUrl);
  cstate.previewUrl = URL.createObjectURL(file);
  c.duration.hidden = true;
  c.video.src = cstate.previewUrl;
  c.name.textContent = file.name;
  c.size.textContent = formatBytes(file.size);
  c.result.hidden = true;
  resetCProgress();
  c.drop.hidden = true;
  c.card.hidden = false;
}

c.video.addEventListener('loadedmetadata', () => {
  if (!Number.isFinite(c.video.duration)) return;
  c.duration.textContent = formatDuration(c.video.duration);
  c.duration.hidden = false;
  // Salta un poco para que la vista previa no sea un fotograma negro.
  c.video.currentTime = Math.min(1, c.video.duration / 2);
});

c.file.addEventListener('change', () => {
  pickFile(c.file.files[0]);
  c.file.value = '';
});
c.drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    c.file.click();
  }
});
c.drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  c.drop.classList.add('over');
});
c.drop.addEventListener('dragleave', () => c.drop.classList.remove('over'));
c.drop.addEventListener('drop', (e) => {
  e.preventDefault();
  c.drop.classList.remove('over');
  pickFile(e.dataTransfer.files[0]);
});
// Evita que el navegador abra el vídeo si se suelta fuera de la zona.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

c.change.addEventListener('click', () => {
  if (cstate.busy) return;
  c.card.hidden = true;
  c.drop.hidden = false;
  showCError('');
  c.file.click();
});

c.level.addEventListener('change', () => {
  c.targetOpts.hidden = c.level.value !== 'target';
  if (!c.targetOpts.hidden) c.target.focus();
});

function setCBusy(busy) {
  cstate.busy = busy;
  for (const el of [c.btn, c.level, c.target, c.height, c.codec, c.change]) el.disabled = busy;
  c.btn.textContent = busy ? 'Comprimiendo…' : 'Comprimir';
}

// Sube el archivo con XHR, que (a diferencia de fetch) informa del avance.
function upload(file, params) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/compress?${new URLSearchParams(params)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = (e.loaded / e.total) * 100;
      c.barFill.style.width = `${pct.toFixed(1)}%`;
      c.stage.textContent = 'Subiendo…';
      c.stats.textContent = `${formatBytes(e.loaded)} de ${formatBytes(e.total)}`;
    };
    xhr.upload.onload = () => {
      c.stage.textContent = 'Analizando el vídeo…';
      c.stats.textContent = '';
      c.barFill.style.width = '0%';
      c.progress.classList.add('processing');
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Error ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Se perdió la conexión con el servidor.'));
    xhr.send(file);
  });
}

c.btn.addEventListener('click', async () => {
  if (!cstate.file || cstate.busy) return;
  const params = { height: c.height.value, codec: c.codec.value };
  if (c.level.value === 'target') {
    const mb = Number(c.target.value);
    if (!(mb >= 1)) {
      showCError('Escribe el tamaño máximo en megas (por ejemplo, 25).');
      c.target.focus();
      return;
    }
    params.targetMb = String(mb);
  } else {
    params.level = c.level.value;
  }

  showCError('');
  c.result.hidden = true;
  resetCProgress();
  c.progress.hidden = false;
  setCBusy(true);

  try {
    const { id } = await upload(cstate.file, params);
    const job = await followProgress(id, c);
    const saved = 100 - (job.outputSize / job.inputSize) * 100;
    c.result.textContent = `${formatBytes(job.inputSize)} → ${formatBytes(job.outputSize)} `
      + `(${Math.round(saved)} % menos)`;
    c.result.hidden = false;
    saveFile(id);
  } catch (err) {
    showCError(err.message);
    resetCProgress();
  } finally {
    setCBusy(false);
  }
});

// Mantiene vivo el servidor mientras la pestaña esté abierta
// (la app de macOS lo apaga solo cuando nadie lo usa).
setInterval(() => fetch('/api/ping').catch(() => {}), 20_000);

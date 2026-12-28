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
    await followProgress(id);
    // Lanza la descarga del archivo en el navegador.
    const a = document.createElement('a');
    a.href = `/api/file/${id}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (err) {
    showError(err.message);
    resetProgress();
  } finally {
    setBusy(false);
  }
});

function followProgress(id) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/progress/${id}`);
    es.onmessage = (ev) => {
      const job = JSON.parse(ev.data);
      els.barFill.style.width = `${job.percent.toFixed(1)}%`;
      els.stage.textContent = job.stage || '';
      els.stats.textContent = [job.speed, job.eta && `quedan ${job.eta}`].filter(Boolean).join(' · ');
      els.progress.classList.toggle('processing', job.status === 'processing');

      if (job.status === 'done') {
        es.close();
        els.stats.textContent = job.fileName || '';
        resolve(job);
      } else if (job.status === 'error') {
        es.close();
        reject(new Error(job.error || 'La descarga ha fallado.'));
      }
    };
    es.onerror = () => {
      es.close();
      reject(new Error('Se perdió la conexión con el servidor.'));
    };
  });
}

// Mantiene vivo el servidor mientras la pestaña esté abierta
// (la app de macOS lo apaga solo cuando nadie lo usa).
setInterval(() => fetch('/api/ping').catch(() => {}), 60_000);

import express from 'express';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const BIN_DIR = path.join(__dirname, 'bin');
const EXE = process.platform === 'win32' ? '.exe' : '';
const localBin = (name) => {
  const p = path.join(BIN_DIR, name + EXE);
  return fs.existsSync(p) ? p : null;
};
const localYtDlp = () => {
  const name = { darwin: 'yt-dlp_macos', win32: 'yt-dlp.exe' }[process.platform]
    || (process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux');
  const p = path.join(BIN_DIR, 'yt-dlp', name);
  return fs.existsSync(p) ? p : null;
};
const YTDLP = process.env.YTDLP_PATH || localYtDlp() || 'yt-dlp';
const FFMPEG = localBin('ffmpeg') || 'ffmpeg';
const FFPROBE = localBin('ffprobe') || 'ffprobe';
// yt-dlp necesita un motor JavaScript para YouTube: usamos el propio Node.
const COMMON_ARGS = ['--js-runtimes', `node:${process.execPath}`];
if (localBin('ffmpeg')) COMMON_ARGS.push('--ffmpeg-location', BIN_DIR);
const MAX_JOBS = 3;
// Si se define (lo hace la app de macOS), el servidor se apaga solo tras
// estos minutos sin ninguna pestaña abierta ni descargas en curso.
const IDLE_SHUTDOWN_MIN = Number(process.env.IDLE_SHUTDOWN_MIN) || 0;
const JOB_TTL_MS = 15 * 60 * 1000;

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
]);

const AUDIO_FORMATS = new Set(['mp3', 'm4a']);
const VIDEO_QUALITIES = new Set(['best', '2160', '1440', '1080', '720', '480', '360']);

// Compresión: CRF de x264 por nivel (en x265 se suma 5, que da una calidad
// visual parecida). La resolución limita el lado corto del vídeo.
const COMPRESS_LEVELS = { light: 23, medium: 26, strong: 30 };
const COMPRESS_HEIGHTS = new Set(['original', '1080', '720', '480', '360']);
const COMPRESS_CODECS = new Set(['h264', 'h265']);
const MAX_UPLOAD_BYTES = 20 * 1024 ** 3;

// ---------- Utilidades ----------

function checkBinary(cmd) {
  const r = spawnSync(cmd, ['-version'], { encoding: 'utf8' });
  return !r.error;
}

function parseYoutubeUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  if (!ALLOWED_HOSTS.has(u.hostname.toLowerCase())) return null;
  return u.toString();
}

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function run(args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, [...COMMON_ARGS, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(cleanError(err) || `yt-dlp terminó con código ${code}`));
    });
  });
}

function cleanError(stderr) {
  const lines = stripAnsi(stderr)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('ERROR:'));
  const last = lines.at(-1);
  return last ? last.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]+:\s*)?/, '') : '';
}

// ---------- Trabajos de descarga ----------

/** @type {Map<string, any>} */
const jobs = new Map();

function publicJob(job) {
  const { id, status, percent, speed, eta, stage, fileName, error, inputSize, outputSize } = job;
  return { id, status, percent, speed, eta, stage, fileName, error, inputSize, outputSize };
}

function emit(job) {
  const data = `data: ${JSON.stringify(publicJob(job))}\n\n`;
  for (const res of job.listeners) res.write(data);
}

function removeJob(id, { sync = false } = {}) {
  const job = jobs.get(id);
  if (!job) return;
  clearTimeout(job.ttl);
  if (job.child && job.child.exitCode === null) job.child.kill('SIGKILL');
  for (const res of job.listeners) res.end();
  // Al apagar el servidor hay que borrar antes de salir del proceso.
  if (sync) fs.rmSync(job.dir, { recursive: true, force: true });
  else fs.rm(job.dir, { recursive: true, force: true }, () => {});
  jobs.delete(id);
}

function buildArgs({ url, type, format, quality, dir }) {
  const args = [
    ...COMMON_ARGS,
    '--no-playlist',
    '--newline',
    '--color', 'never',
    '--no-mtime',
    '--windows-filenames',
    '--embed-metadata',
    '--progress-template',
    'download:@@P|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '-o', path.join(dir, '%(title).150B.%(ext)s'),
  ];

  if (type === 'audio') {
    args.push('-f', 'ba/b', '-x', '--audio-format', format, '--audio-quality', '0');
  } else {
    const sort = quality === 'best' ? 'res,vcodec:h264,acodec:m4a' : `res:${quality},vcodec:h264,acodec:m4a`;
    args.push('-f', 'bv*+ba/b', '-S', sort, '--merge-output-format', 'mp4');
  }

  args.push('--', url);
  return args;
}

function startJob(opts) {
  const id = randomUUID();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multimediaplay-'));
  const job = {
    id,
    dir,
    status: 'downloading',
    stage: 'Preparando…',
    percent: 0,
    speed: '',
    eta: '',
    streams: 0,
    totalStreams: opts.type === 'video' ? 2 : 1,
    fileName: null,
    filePath: null,
    error: null,
    listeners: new Set(),
    stderr: '',
  };
  jobs.set(id, job);
  job.ttl = setTimeout(() => removeJob(id), JOB_TTL_MS);

  const child = spawn(YTDLP, buildArgs({ ...opts, dir }), { stdio: ['ignore', 'pipe', 'pipe'] });
  job.child = child;

  const onLine = (line) => {
    line = stripAnsi(line).trim();
    if (!line) return;

    if (line.startsWith('@@P|')) {
      const [, pct, speed, eta] = line.split('|');
      const p = parseFloat(pct);
      if (!Number.isNaN(p)) {
        // En vídeo se bajan dos pistas (imagen + sonido): repartimos la barra.
        const idx = Math.max(job.streams - 1, 0);
        const span = 100 / job.totalStreams;
        job.percent = Math.min(99, idx * span + (p * span) / 100);
      }
      job.speed = (speed || '').trim().replace('Unknown B/s', '');
      job.eta = (eta || '').trim().replace('Unknown', '');
      job.stage = job.totalStreams > 1
        ? (job.streams <= 1 ? 'Descargando imagen…' : 'Descargando sonido…')
        : 'Descargando…';
      emit(job);
    } else if (line.startsWith('[download] Destination:')) {
      job.streams = Math.min(job.streams + 1, job.totalStreams);
    } else if (/^\[(Merger|ExtractAudio|VideoConvertor|Metadata|FixupM\w+)\]/.test(line)) {
      job.status = 'processing';
      job.stage = line.startsWith('[ExtractAudio]') ? 'Convirtiendo audio…' : 'Procesando archivo…';
      job.speed = '';
      job.eta = '';
      emit(job);
    } else if (/has already been downloaded/.test(line)) {
      job.streams = Math.min(job.streams + 1, job.totalStreams);
    }
  };

  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    const parts = buf.split(/\r?\n|\r/);
    buf = parts.pop();
    parts.forEach(onLine);
  });
  child.stderr.on('data', (d) => (job.stderr += d));

  child.on('error', (e) => {
    job.status = 'error';
    job.error = `No se pudo ejecutar yt-dlp: ${e.message}`;
    emit(job);
  });

  child.on('close', (code) => {
    if (buf) onLine(buf);
    if (job.status === 'error') return;
    if (code !== 0) {
      job.status = 'error';
      job.error = cleanError(job.stderr) || 'La descarga ha fallado.';
      emit(job);
      return;
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => !f.endsWith('.part') && !f.endsWith('.ytdl') && !f.startsWith('.'))
      .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.size - a.size);
    if (!files.length) {
      job.status = 'error';
      job.error = 'No se ha generado ningún archivo.';
    } else {
      job.status = 'done';
      job.percent = 100;
      job.stage = '¡Listo!';
      job.fileName = files[0].f;
      job.filePath = path.join(dir, files[0].f);
    }
    emit(job);
  });

  return job;
}

// ---------- Compresión de vídeo ----------

let activeUploads = 0;

function isBusy(job) {
  return job.status === 'downloading' || job.status === 'processing';
}

function formatEta(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? `${h}:` : '') + `${mm}:${String(s).padStart(2, '0')}`;
}

function probe(file) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file];
    const child = spawn(FFPROBE, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => reject(new Error(`No se pudo ejecutar ffprobe: ${e.message}`)));
    child.on('close', (code) => {
      let info = null;
      try {
        info = JSON.parse(out);
      } catch {}
      const hasVideo = info?.streams?.some((s) => s.codec_type === 'video');
      const duration = Number(info?.format?.duration);
      if (code !== 0 || !hasVideo) return reject(new Error('El archivo no es un vídeo que se pueda leer.'));
      resolve({ duration: Number.isFinite(duration) ? duration : 0 });
    });
  });
}

function buildCompressArgs({ input, output, level, height, codec, targetMb, duration }) {
  const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', input, '-map', '0:v:0', '-map', '0:a:0?'];

  // Limita el lado corto (sirve para vídeos horizontales y verticales) y
  // deja siempre dimensiones pares, que yuv420p exige.
  const vf = height === 'original'
    ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
    : `scale='if(gt(iw,ih),-2,min(${height},trunc(iw/2)*2))':'if(gt(iw,ih),min(${height},trunc(ih/2)*2),-2)'`;
  args.push('-vf', vf, '-pix_fmt', 'yuv420p');

  let audioKbps = level === 'strong' ? 96 : 128;
  let videoKbps = null;
  if (targetMb) {
    // Reserva un 4 % para el contenedor y reparte el resto entre imagen y sonido.
    const totalKbps = (targetMb * 8 * 1024 * 0.96) / duration;
    if (totalKbps < 400) audioKbps = 64;
    videoKbps = Math.floor(totalKbps - audioKbps);
  }

  if (codec === 'h265') {
    args.push('-c:v', 'libx265', '-preset', 'fast', '-tag:v', 'hvc1', '-x265-params', 'log-level=error');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'medium');
  }
  if (videoKbps) {
    args.push('-b:v', `${videoKbps}k`, '-maxrate', `${Math.floor(videoKbps * 1.5)}k`, '-bufsize', `${videoKbps * 2}k`);
  } else {
    args.push('-crf', String(COMPRESS_LEVELS[level] + (codec === 'h265' ? 5 : 0)));
  }

  args.push(
    '-c:a', 'aac', '-b:a', `${audioKbps}k`,
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    output,
  );
  return args;
}

function startCompressJob({ dir, input, inputSize, originalName, duration, ...opts }) {
  const id = randomUUID();
  const base = path.parse(originalName).name || 'video';
  const output = path.join(dir, 'output.mp4');
  const job = {
    id,
    dir,
    status: 'processing',
    stage: 'Comprimiendo…',
    percent: 0,
    speed: '',
    eta: '',
    fileName: null,
    filePath: null,
    error: null,
    inputSize,
    outputSize: null,
    listeners: new Set(),
    stderr: '',
  };
  jobs.set(id, job);
  job.ttl = setTimeout(() => removeJob(id), JOB_TTL_MS);

  const child = spawn(FFMPEG, buildCompressArgs({ input, output, duration, ...opts }), {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  job.child = child;

  let buf = '';
  let speed = 0;
  child.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const [key, value = ''] = line.trim().split('=');
      if (key === 'speed') {
        speed = parseFloat(value) || 0;
      } else if (key === 'out_time_us' && duration > 0) {
        const done = Number(value) / 1e6;
        if (!Number.isFinite(done) || done < 0) continue;
        job.percent = Math.min(99, (done / duration) * 100);
        job.speed = speed ? `${speed.toFixed(1).replace('.', ',')}×` : '';
        job.eta = speed ? formatEta((duration - done) / speed) : '';
      } else if (key === 'progress') {
        emit(job);
      }
    }
  });
  child.stderr.on('data', (d) => (job.stderr += d));

  child.on('error', (e) => {
    job.status = 'error';
    job.error = `No se pudo ejecutar ffmpeg: ${e.message}`;
    emit(job);
  });

  child.on('close', (code) => {
    if (job.status === 'error') return;
    if (code !== 0 || !fs.existsSync(output)) {
      const last = stripAnsi(job.stderr).trim().split('\n').at(-1);
      job.status = 'error';
      job.error = last ? `La compresión ha fallado: ${last}` : 'La compresión ha fallado.';
      emit(job);
      return;
    }
    fs.rm(input, { force: true }, () => {});
    job.outputSize = fs.statSync(output).size;
    if (job.outputSize >= inputSize) {
      job.status = 'error';
      job.error = 'El vídeo ya estaba muy comprimido y el resultado no ocupa menos. '
        + 'Prueba con una compresión más fuerte o una resolución menor.';
      emit(job);
      return;
    }
    job.status = 'done';
    job.percent = 100;
    job.stage = '¡Listo!';
    job.speed = '';
    job.eta = '';
    job.fileName = `${base} (comprimido).mp4`;
    job.filePath = output;
    emit(job);
  });

  return job;
}

// ---------- Rutas ----------

const app = express();
let lastActivity = Date.now();
app.use((req, res, next) => {
  lastActivity = Date.now();
  next();
});
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/info', async (req, res) => {
  const url = parseYoutubeUrl(req.body?.url);
  if (!url) return res.status(400).json({ error: 'Eso no parece un enlace de YouTube válido.' });

  try {
    const out = await run(['-J', '--no-playlist', '--no-warnings', '--', url], { timeoutMs: 45_000 });
    const info = JSON.parse(out);
    const heights = [
      ...new Set(
        (info.formats || [])
          .filter((f) => f.vcodec && f.vcodec !== 'none' && f.height)
          .map((f) => f.height),
      ),
    ].sort((a, b) => b - a);

    const qualities = ['2160', '1440', '1080', '720', '480', '360'].filter((q) =>
      heights.some((h) => h >= Number(q) * 0.9),
    );

    res.json({
      title: info.title,
      uploader: info.uploader || info.channel,
      duration: info.duration,
      thumbnail: info.thumbnail,
      isLive: Boolean(info.is_live),
      qualities,
    });
  } catch (e) {
    res.status(502).json({ error: e.message || 'No se pudo obtener la información del vídeo.' });
  }
});

app.post('/api/download', (req, res) => {
  const url = parseYoutubeUrl(req.body?.url);
  if (!url) return res.status(400).json({ error: 'Enlace no válido.' });

  const type = req.body?.type === 'audio' ? 'audio' : 'video';
  const format = AUDIO_FORMATS.has(req.body?.format) ? req.body.format : 'mp3';
  const quality = VIDEO_QUALITIES.has(String(req.body?.quality)) ? String(req.body.quality) : 'best';

  if ([...jobs.values()].filter(isBusy).length + activeUploads >= MAX_JOBS) {
    return res.status(429).json({ error: 'Hay demasiadas descargas en curso. Espera a que termine alguna.' });
  }

  const job = startJob({ url, type, format, quality });
  res.json({ id: job.id });
});

// El cuerpo es el propio archivo (sin multipart) y las opciones van en la URL.
app.post('/api/compress', async (req, res) => {
  const level = req.query.level in COMPRESS_LEVELS ? req.query.level : 'medium';
  const height = COMPRESS_HEIGHTS.has(String(req.query.height)) ? String(req.query.height) : 'original';
  const codec = COMPRESS_CODECS.has(req.query.codec) ? req.query.codec : 'h264';
  const targetMb = req.query.targetMb ? Number(req.query.targetMb) : null;
  let originalName = 'video';
  try {
    originalName = path.basename(decodeURIComponent(req.get('X-File-Name') || 'video')).slice(0, 200);
  } catch {}

  const fail = (status, error) => {
    req.resume();
    res.status(status).json({ error });
  };
  if (targetMb !== null && !(targetMb >= 1 && targetMb <= 100_000)) {
    return fail(400, 'El tamaño objetivo debe ser un número de megas mayor que 0.');
  }
  const declared = Number(req.get('Content-Length'));
  if (declared > MAX_UPLOAD_BYTES) return fail(413, 'El archivo es demasiado grande (máximo 20 GB).');
  if ([...jobs.values()].filter(isBusy).length + activeUploads >= MAX_JOBS) {
    return fail(429, 'Hay demasiados trabajos en curso. Espera a que termine alguno.');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multimediaplay-'));
  const ext = (path.extname(originalName).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || ['.bin'])[0];
  const input = path.join(dir, `input${ext}`);
  let received = 0;
  activeUploads++;

  try {
    await pipeline(
      req,
      new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          lastActivity = Date.now();
          if (received > MAX_UPLOAD_BYTES) cb(new Error('too-big'));
          else cb(null, chunk);
        },
      }),
      fs.createWriteStream(input),
    );
  } catch (e) {
    activeUploads--;
    fs.rm(dir, { recursive: true, force: true }, () => {});
    if (e.message === 'too-big') return fail(413, 'El archivo es demasiado grande (máximo 20 GB).');
    return res.headersSent || res.destroyed ? undefined : res.status(400).json({ error: 'La subida se ha interrumpido.' });
  }
  activeUploads--;

  if (!received) {
    fs.rm(dir, { recursive: true, force: true }, () => {});
    return res.status(400).json({ error: 'No se ha recibido ningún archivo.' });
  }

  try {
    const { duration } = await probe(input);
    if (targetMb && !duration) throw new Error('No se sabe cuánto dura el vídeo, así que no se puede ajustar a un tamaño.');
    if (targetMb && (targetMb * 8 * 1024 * 0.96) / duration < 150) {
      throw new Error(`${targetMb} MB es demasiado poco para un vídeo de esta duración.`);
    }
    const job = startCompressJob({ dir, input, inputSize: received, originalName, duration, level, height, codec, targetMb });
    res.json({ id: job.id });
  } catch (e) {
    fs.rm(dir, { recursive: true, force: true }, () => {});
    res.status(400).json({ error: e.message });
  }
});

// La página llama aquí cada 20 s mientras está abierta.
app.get('/api/ping', (req, res) => res.status(204).end());

app.get('/api/progress/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).end();

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(publicJob(job))}\n\n`);
  job.listeners.add(res);
  req.on('close', () => job.listeners.delete(res));
});

app.get('/api/file/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== 'done') return res.status(404).send('Archivo no disponible.');
  res.download(job.filePath, job.fileName, () => removeJob(job.id));
});

app.delete('/api/job/:id', (req, res) => {
  removeJob(req.params.id);
  res.status(204).end();
});

// ---------- Arranque ----------

// Borra carpetas temporales que quedaran de ejecuciones anteriores.
for (const name of fs.readdirSync(os.tmpdir())) {
  if (name.startsWith('multimediaplay-')) {
    fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
  }
}

if (!checkBinary(YTDLP)) {
  console.warn('⚠️  No se encuentra yt-dlp. Ejecuta: npm install');
}
if (!checkBinary(FFMPEG)) {
  console.warn('⚠️  No se encuentra ffmpeg (necesario para MP3 y para unir vídeo+audio). Ejecuta: npm install');
}
if (!checkBinary(FFPROBE)) {
  console.warn('⚠️  No se encuentra ffprobe (necesario para comprimir vídeo). Ejecuta: npm install');
}

const server = app.listen(PORT, HOST, () => {
  console.log(`MultimediaPlay listo en http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

function shutdown() {
  for (const id of [...jobs.keys()]) removeJob(id, { sync: true });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
if (IDLE_SHUTDOWN_MIN > 0) {
  setInterval(() => {
    const busy = activeUploads > 0 || [...jobs.values()].some(isBusy);
    if (!busy && Date.now() - lastActivity > IDLE_SHUTDOWN_MIN * 60_000) {
      console.log(`Sin actividad durante ${IDLE_SHUTDOWN_MIN} min: apagando.`);
      shutdown();
    }
  }, 10_000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

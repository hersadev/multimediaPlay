// Prepara bin/ con yt-dlp, ffmpeg y ffprobe para que la app funcione sin
// depender de Homebrew ni de nada instalado en el sistema.
//
// yt-dlp se instala en su versión "onedir" (carpeta con el ejecutable y sus
// librerías) porque arranca en ~0,5 s; la versión de un solo archivo se
// descomprime entera en cada ejecución y tarda >10 s.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binDir = path.join(root, 'bin');
const ytDir = path.join(binDir, 'yt-dlp');
const isWin = process.platform === 'win32';
const exe = (name) => (isWin ? `${name}.exe` : name);

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const YTDLP = {
  darwin: { zip: 'yt-dlp_macos.zip', exe: 'yt-dlp_macos' },
  linux:
    process.arch === 'arm64'
      ? { zip: 'yt-dlp_linux_aarch64.zip', exe: 'yt-dlp_linux_aarch64' }
      : { zip: 'yt-dlp_linux.zip', exe: 'yt-dlp_linux' },
  win32: { zip: 'yt-dlp_win.zip', exe: 'yt-dlp.exe' },
}[process.platform];

async function fetchToFile(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${url}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

function unzip(file, dir) {
  if (isWin) execFileSync('tar', ['-xf', file, '-C', dir]);
  else execFileSync('unzip', ['-oq', file, '-d', dir]);
}

async function installYtDlp({ force = false } = {}) {
  if (!YTDLP) throw new Error(`Plataforma no soportada: ${process.platform}`);
  const target = path.join(ytDir, YTDLP.exe);
  if (fs.existsSync(target) && !force) {
    console.log('✓ yt-dlp ya está en bin/ (usa "npm run update-ytdlp" para actualizarlo)');
    return;
  }

  console.log(`↓ Descargando yt-dlp (${YTDLP.zip})…`);
  const tmpDir = `${ytDir}.tmp`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const zipPath = path.join(binDir, YTDLP.zip);
  await fetchToFile(`${RELEASES}/${YTDLP.zip}`, zipPath);
  unzip(zipPath, tmpDir);
  fs.rmSync(zipPath, { force: true });

  const extracted = path.join(tmpDir, YTDLP.exe);
  if (!fs.existsSync(extracted)) throw new Error(`El zip no contiene ${YTDLP.exe}`);
  fs.chmodSync(extracted, 0o755);

  fs.rmSync(ytDir, { recursive: true, force: true });
  fs.renameSync(tmpDir, ytDir);
  console.log('✓ yt-dlp instalado en bin/yt-dlp/');
}

function copyBinary(name, source) {
  if (!source || !fs.existsSync(source)) {
    console.warn(`⚠️  No hay binario de ${name} para esta plataforma`);
    return;
  }
  const dest = path.join(binDir, exe(name));
  fs.rmSync(dest, { force: true });
  fs.copyFileSync(source, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`✓ ${name} copiado a bin/`);
}

fs.mkdirSync(binDir, { recursive: true });
const update = process.argv.includes('--update');
await installYtDlp({ force: update });
if (!update) {
  copyBinary('ffmpeg', require('ffmpeg-static'));
  copyBinary('ffprobe', require('ffprobe-static').path);
}

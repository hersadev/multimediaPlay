#!/bin/bash
# Crea MultimediaPlay.app en ~/Applications y un alias en el Escritorio.
# Al abrirla arranca el servidor en segundo plano (sin Terminal) y abre el
# navegador. Si ya está en marcha, solo abre el navegador.
#
# Vuelve a ejecutarlo si mueves el proyecto o cambias de versión de Node.
set -euo pipefail

if [[ "$(uname)" != "Darwin" ]]; then
  echo "Este script solo funciona en macOS." >&2
  exit 1
fi

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="$(command -v node || true)"
APP_NAME="MultimediaPlay"
APP_DIR="$HOME/Applications"
APP_PATH="$APP_DIR/$APP_NAME.app"
PORT="${PORT:-3000}"
IDLE_MIN="${IDLE_SHUTDOWN_MIN:-15}"
LOG="$HOME/Library/Logs/$APP_NAME.log"

if [[ -z "$NODE_BIN" ]]; then
  echo "No se encuentra node en el PATH." >&2
  exit 1
fi
if [[ ! -d "$PROJECT_DIR/node_modules" ]]; then
  echo "Falta node_modules: ejecuta primero 'npm install'." >&2
  exit 1
fi

# AppleScript escapa las cadenas con comillas dobles y barras invertidas.
as_str() { printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/launcher.applescript" <<EOF
set projectDir to $(as_str "$PROJECT_DIR")
set nodeBin to $(as_str "$NODE_BIN")
set logFile to $(as_str "$LOG")
set appUrl to "http://127.0.0.1:$PORT"

on isUp(appUrl)
	try
		do shell script "curl -s -o /dev/null --max-time 1 " & quoted form of (appUrl & "/api/ping")
		return true
	on error
		return false
	end try
end isUp

if not isUp(appUrl) then
	-- Todo el grupo redirige sus salidas: si no, do shell script espera para siempre.
	do shell script "(cd " & quoted form of projectDir & " && PORT=$PORT IDLE_SHUTDOWN_MIN=$IDLE_MIN exec nohup " & quoted form of nodeBin & " server.js) > " & quoted form of logFile & " 2>&1 < /dev/null &"
	set ready to false
	repeat 60 times
		delay 0.5
		if isUp(appUrl) then
			set ready to true
			exit repeat
		end if
	end repeat
	if not ready then
		display dialog "MultimediaPlay no ha podido arrancar." & return & return & "Mira el registro en:" & return & logFile buttons {"Vale"} default button 1 with icon stop with title "MultimediaPlay"
		return
	end if
end if

open location appUrl
EOF

mkdir -p "$APP_DIR"
rm -rf "$APP_PATH"
osacompile -o "$APP_PATH" "$TMP/launcher.applescript"

# Icono: se dibuja a partir de un SVG con AppKit (fondo transparente).
cat > "$TMP/render.js" <<'EOF'
ObjC.import('AppKit');
function run(argv) {
  const img = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, 1024, 1024, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 1024, 1024), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);
  $.NSGraphicsContext.restoreGraphicsState;
  rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).writeToFileAtomically(argv[1], true);
}
EOF
cat > "$TMP/icon.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7c5cff"/>
      <stop offset="1" stop-color="#ff5c8a"/>
    </linearGradient>
  </defs>
  <rect x="80" y="80" width="864" height="864" rx="200" fill="url(#g)"/>
  <path d="M390 300 L390 560 L700 430 Z" fill="#fff"/>
  <rect x="300" y="650" width="424" height="60" rx="30" fill="#fff"/>
</svg>
EOF
if osascript -l JavaScript "$TMP/render.js" "$TMP/icon.svg" "$TMP/icon.png" >/dev/null 2>&1 && [[ -f "$TMP/icon.png" ]]; then
  ICONSET="$TMP/icon.iconset"
  mkdir -p "$ICONSET"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$TMP/icon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$TMP/icon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP_PATH/Contents/Resources/applet.icns"
  touch "$APP_PATH"
else
  echo "  (no se pudo generar el icono; se queda el de AppleScript)"
fi

# Alias en el Escritorio.
osascript >/dev/null <<EOF
tell application "Finder"
	set appFile to POSIX file $(as_str "$APP_PATH") as alias
	set desk to path to desktop folder
	if exists file "$APP_NAME" of desk then delete file "$APP_NAME" of desk
	set newAlias to make alias file to appFile at desk
	set name of newAlias to "$APP_NAME"
end tell
EOF

echo "✓ App creada en $APP_PATH"
echo "✓ Alias en el Escritorio"
echo "  Arrástrala al Dock si la quieres siempre a mano."

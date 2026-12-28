# MultimediaPlay

Web local para pegar un enlace de YouTube y descargar el **audio** (MP3 o M4A)
o el **vídeo** (MP4, eligiendo calidad).

Usa [yt-dlp](https://github.com/yt-dlp/yt-dlp) para la descarga y
[ffmpeg](https://ffmpeg.org) para convertir el audio y unir imagen y sonido.
Ambos se instalan solos dentro de `bin/` al hacer `npm install`; no hace falta
Homebrew ni nada más en el sistema.

## Requisitos

- Node.js 18 o superior (también hace de motor JavaScript para yt-dlp).

## Uso

```bash
npm install     # instala dependencias y prepara bin/ (yt-dlp, ffmpeg, ffprobe)
npm start       # http://127.0.0.1:3000
```

Abre <http://127.0.0.1:3000>, pega el enlace, pulsa **Buscar**, elige
**Audio** o **Vídeo** y **Descargar**.

La primera petición tras instalar puede tardar unos segundos más mientras
macOS verifica el ejecutable de yt-dlp.

### App de macOS (sin Terminal)

```bash
npm run crear-app
```

Crea `~/Applications/MultimediaPlay.app` y un alias en el Escritorio. Al
abrirla con doble clic arranca el servidor en segundo plano y abre el
navegador; si ya estaba en marcha, solo abre el navegador. El servidor se
apaga solo 5 minutos después de cerrar la pestaña (si la vuelves a abrir antes,
la cuenta atrás se reinicia) y nunca mientras haya una descarga en curso.

- Registro del servidor: `~/Library/Logs/MultimediaPlay.log`
- Vuelve a ejecutar `npm run crear-app` si mueves el proyecto de carpeta o
  cambias de versión de Node (la app guarda ambas rutas).

### Mantener yt-dlp al día

YouTube cambia a menudo y yt-dlp se actualiza para seguirle. Si las descargas
empiezan a fallar:

```bash
npm run update-ytdlp
```

### Variables de entorno

| Variable      | Por defecto | Uso                                          |
| ------------- | ----------- | -------------------------------------------- |
| `PORT`        | `3000`      | Puerto del servidor                          |
| `HOST`        | `127.0.0.1` | `0.0.0.0` para abrirlo a tu red local        |
| `YTDLP_PATH`  | —           | Ruta a otro ejecutable de yt-dlp             |

## Cómo funciona

1. `POST /api/info` — obtiene título, miniatura, duración y calidades.
2. `POST /api/download` — lanza la descarga en una carpeta temporal y devuelve un id.
3. `GET /api/progress/:id` — progreso en tiempo real (Server-Sent Events).
4. `GET /api/file/:id` — entrega el archivo y borra la carpeta temporal.

Solo se aceptan enlaces de dominios de YouTube y los argumentos se pasan a
yt-dlp sin shell, así que no se puede inyectar nada en el comando.

## Aviso

Descarga solo contenido propio o que tengas permiso para guardar. Las
condiciones de uso de YouTube no permiten descargar sin autorización.

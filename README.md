# Monitor de tráfico vehicular

Sistema para detección vehicular, estimación de velocidad por homografía y lectura de matrículas en **tiempo real** (cámaras RTSP o transmisiones en vivo de YouTube) o desde archivos de video locales. YOLO y ByteTrack ejecutan inferencia en Python; NestJS recibe los eventos y el stream MJPEG anotado; Next.js muestra la transmisión en vivo y los resultados.

## Emisión y detección en tiempo real

El panel web muestra el **stream MJPEG anotado** que envía el worker (`POST /api/v1/telemetry/frames/:camera` -> `GET /api/v1/stream/:camera`), donde se visualizan en vivo las cajas de vehículos, su velocidad estimada en km/h, la línea de cruce y las matrículas reconocidas. También incluye un conmutador para ver la transmisión pública de referencia de [Main Street, Canmore](https://www.youtube.com/watch?v=_0wPODlF9wU) en YouTube.

## Inicio

1. Copie `.env.example` a `.env` y sustituya todas las contraseñas y secretos. Ajuste `NEXT_PUBLIC_API_URL` a la dirección del backend accesible desde el navegador y `CORS_ORIGIN` a la del frontend.
2. Ejecute `docker compose up --build -d db backend frontend` y abra http://localhost:3000. Inicie sesión con las credenciales configuradas.
3. Guarde una calibración en la interfaz y copie su JSON a `worker/data/calibration.json`. Los cuatro puntos de imagen deben corresponder, en el mismo orden, a las coordenadas del plano en metros; `exitLine` define los dos extremos de la línea en píxeles. Ejemplo ilustrativo, **no válido para medición real**:

```json
{"imagePoints":[[100,100],[600,100],[600,400],[100,400]],"worldPoints":[[0,0],[10,0],[10,20],[0,20]],"exitLine":[[100,300],[600,300]]}
```

4. Ejecute el worker según la fuente de video que desee analizar y ver en vivo en el panel:
   - **Cámara IP / RTSP real:**
     `docker compose --profile worker run --rm worker python -m traffic_worker rtsp://usuario:clave@192.168.1.50:554/stream --calibration /data/calibration.json`
   - **Transmisión en vivo de YouTube o página con stream embebido (pruebas sin cámara física):**
     `docker compose --profile worker run --rm worker python -m traffic_worker "https://seejh.ai/live/town-square-cache/" --calibration /data/calibration.json`
     *(Si la página carga el reproductor dinámicamente por JavaScript y no expone el `.m3u8` o el enlace de YouTube en el HTML inicial, copie la URL `.m3u8` desde la pestaña Red/Network del navegador o use el enlace directo del canal en YouTube.)*
   - **Archivo de video local** (coloque el video en `videos/input.mp4`, agregue `--loop` si desea simular transmisión continua):
     `docker compose --profile worker run --rm worker python -m traffic_worker /videos/input.mp4 --calibration /data/calibration.json --loop`
   - Para activar ALPR en cualquiera de los modos, agregue `--plate-model /data/plate.pt` (o defina `PLATE_MODEL` en `.env`). Use `--stream-fps 10` y `--stream-quality 75` para ajustar fluidez vs ancho de banda, o `--no-stream` si solo desea registrar eventos sin enviar video anotado.

El modelo de vehículos predeterminado es `yolo11n.pt`, descargado por Ultralytics al primer uso. Para ALPR se necesita un modelo YOLO **específico para detección de matrículas**, proporcionado por el operador, con `--plate-model` o `PLATE_MODEL`; EasyOCR descargará sus pesos al primer uso. Sin ese modelo se registran vehículos sin matrícula ni evidencia. El patrón `PLATE_REGEX` se puede configurar según la jurisdicción; el predeterminado solo comprueba 5 a 10 caracteres alfanuméricos y no acredita validez legal. COCO no distingue VAN de CAR; no se infiere VAN sin un modelo de clases adecuado.

El worker usa el pie de la caja detectada y la homografía para medir el desplazamiento entre la primera observación y el cruce. La confianza de velocidad refleja únicamente la cantidad de observaciones, no una incertidumbre metrológica. La precisión depende de calibración, perspectiva, seguimiento y FPS; no debe utilizarse para sanciones sin validación independiente. La fase semafórica y el carril no se infieren y se omiten. La hora se deriva de `--start-time` y el índice/FPS; si no se proporciona, el origen es el inicio del procesamiento, no la hora real de captura.

Los eventos se insertan en una cola SQLite persistente antes del envío. Se reintentan durante el procesamiento y al siguiente arranque; para reintentar después de terminar un video, vuelva a ejecutar el worker. El volumen `worker/data` conserva la cola. Cada ejecución nueva vuelve a analizar el archivo y crea eventos nuevos: la idempotencia cubre reintentos de un mismo evento, no reprocesamientos completos. Las capturas se guardan en el volumen compartido y se sirven solamente con JWT. Proteja el acceso al almacenamiento y defina una política de retención apropiada.

El límite de velocidad para alertas se configura con `SPEED_LIMIT_KMH` en el entorno del backend (60 por defecto). El API de lectura está protegido por JWT; el lote usa `X-Worker-Id` y `X-Worker-Token`. El panel guarda el token solo en memoria. El historial muestra hasta 100 eventos y las tarjetas agregan las últimas 60 ventanas disponibles, que pueden pertenecer a distintas intersecciones y no necesariamente a los últimos 60 minutos. Los eventos en tiempo real requieren conexión Socket.IO.

## Desarrollo

- Backend: `cd backend; npm install; npx prisma generate; npm run build`; aplique migraciones con `npx prisma migrate deploy` contra PostgreSQL.
- Frontend: `cd frontend; npm install; npm run build`.
- Worker: Python 3.11 o superior, `pip install -r worker/requirements.txt`.

Para producción faltan, entre otros, HTTPS y gestión de usuarios/secretos, paginación, retención, calibración asistida sobre imágenes, selección y evaluación de modelos ALPR, supervisión continua de la cola y pruebas con videos y condiciones de cámara reales.

# Monitor de tráfico vehicular

Primera versión para archivos de video: YOLO y ByteTrack ejecutan inferencia en Python; NestJS valida, registra y publica eventos; Next.js muestra los resultados. RTSP queda como extensión futura y no está implementado.

## Prueba de cámara en vivo

El panel muestra la transmisión pública de [Main Street, Canmore](https://www.youtube.com/watch?v=_0wPODlF9wU) mediante el reproductor de YouTube, si el proveedor permite su inserción. Esta vista es solo de visualización: el worker todavía no recibe sus fotogramas, no analiza el semáforo y no genera alertas de esta cámara. La fuente de análisis y su autorización deben definirse antes de conectar la detección en vivo. Las métricas existentes pertenecen a eventos previamente registrados y no demuestran que esta cámara esté siendo analizada.

## Inicio

1. Copie `.env.example` a `.env` y sustituya todas las contraseñas y secretos. Ajuste `NEXT_PUBLIC_API_URL` a la dirección del backend accesible desde el navegador y `CORS_ORIGIN` a la del frontend.
2. Ejecute `docker compose up --build -d db backend frontend` y abra http://localhost:3000. Inicie sesión con las credenciales configuradas.
3. Guarde una calibración en la interfaz. Copie su JSON a `worker/data/calibration.json`. Los cuatro puntos de imagen deben corresponder, en el mismo orden, a las coordenadas del plano en metros; `exitLine` define los dos extremos de la línea en píxeles. Ejemplo ilustrativo, **no válido para medición real**:

```json
{"imagePoints":[[100,100],[600,100],[600,400],[100,400]],"worldPoints":[[0,0],[10,0],[10,20],[0,20]],"exitLine":[[100,300],[600,300]]}
```

4. Coloque el video en `videos/input.mp4` y ejecute `docker compose --profile worker run --rm worker`. Se admiten archivos compatibles con OpenCV como MP4, AVI y MKV. Para otros nombres, modelos o una hora de inicio conocida, sobrescriba el comando: `docker compose --profile worker run --rm worker python -m traffic_worker /videos/archivo.mp4 --calibration /data/calibration.json --start-time 2026-12-05T21:00:00Z --plate-model /data/plate.pt`.

El modelo de vehículos predeterminado es `yolo11n.pt`, descargado por Ultralytics al primer uso. Para ALPR se necesita un modelo YOLO **específico para detección de matrículas**, proporcionado por el operador, con `--plate-model` o `PLATE_MODEL`; EasyOCR descargará sus pesos al primer uso. Sin ese modelo se registran vehículos sin matrícula ni evidencia. El patrón `PLATE_REGEX` se puede configurar según la jurisdicción; el predeterminado solo comprueba 5 a 10 caracteres alfanuméricos y no acredita validez legal. COCO no distingue VAN de CAR; no se infiere VAN sin un modelo de clases adecuado.

El worker usa el pie de la caja detectada y la homografía para medir el desplazamiento entre la primera observación y el cruce. La confianza de velocidad refleja únicamente la cantidad de observaciones, no una incertidumbre metrológica. La precisión depende de calibración, perspectiva, seguimiento y FPS; no debe utilizarse para sanciones sin validación independiente. La fase semafórica y el carril no se infieren y se omiten. La hora se deriva de `--start-time` y el índice/FPS; si no se proporciona, el origen es el inicio del procesamiento, no la hora real de captura.

Los eventos se insertan en una cola SQLite persistente antes del envío. Se reintentan durante el procesamiento y al siguiente arranque; para reintentar después de terminar un video, vuelva a ejecutar el worker. El volumen `worker/data` conserva la cola. Cada ejecución nueva vuelve a analizar el archivo y crea eventos nuevos: la idempotencia cubre reintentos de un mismo evento, no reprocesamientos completos. Las capturas se guardan en el volumen compartido y se sirven solamente con JWT. Proteja el acceso al almacenamiento y defina una política de retención apropiada.

El límite de velocidad para alertas se configura con `SPEED_LIMIT_KMH` en el entorno del backend (60 por defecto). El API de lectura está protegido por JWT; el lote usa `X-Worker-Id` y `X-Worker-Token`. El panel guarda el token solo en memoria. El historial muestra hasta 100 eventos y las tarjetas agregan las últimas 60 ventanas disponibles, que pueden pertenecer a distintas intersecciones y no necesariamente a los últimos 60 minutos. Los eventos en tiempo real requieren conexión Socket.IO.

## Desarrollo

- Backend: `cd backend; npm install; npx prisma generate; npm run build`; aplique migraciones con `npx prisma migrate deploy` contra PostgreSQL.
- Frontend: `cd frontend; npm install; npm run build`.
- Worker: Python 3.11 o superior, `pip install -r worker/requirements.txt`.

Para producción faltan, entre otros, HTTPS y gestión de usuarios/secretos, paginación, retención, calibración asistida sobre imágenes, selección y evaluación de modelos ALPR, supervisión continua de la cola y pruebas con videos y condiciones de cámara reales.

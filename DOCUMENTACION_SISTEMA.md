# Sistema de monitoreo de tráfico vehicular

## Objetivo

Analizar inicialmente archivos de video de intersecciones semaforizadas para registrar vehículos, leer matrículas y estimar velocidades. La arquitectura separa la inferencia del backend y permite incorporar una fuente RTSP en una fase posterior.

## Requisitos funcionales

- Clasificar vehículos como `CAR`, `MOTORCYCLE`, `BUS`, `TRUCK`, `VAN` o `UNKNOWN`.
- Registrar matrícula normalizada, texto OCR crudo, confianza, validez de formato y evidencia.
- Estimar velocidad en km/h mediante una homografía calibrada sobre el plano de la vía.
- Consolidar un evento por vehículo al cruzar una línea de salida; registrar archivo, instante dentro del video y fecha UTC.
- Mantener eventos pendientes en SQLite y enviarlos en lotes cuando el backend esté disponible.
- Validar y registrar eventos en PostgreSQL con idempotencia, métricas de 60 segundos, alertas y emisión por Socket.IO.
- Mostrar indicadores, detecciones, evidencias, filtros de historial y configuración de calibración.

## Arquitectura

1. **Worker Python:** OpenCV abre el video y obtiene sus FPS; Ultralytics YOLO y ByteTrack detectan y siguen vehículos; una homografía transforma coordenadas al plano de la vía. Un detector de matrículas independiente y EasyOCR son opcionales. Los eventos se guardan en SQLite antes de enviarse por HTTP.
2. **Backend NestJS:** valida los eventos, autentica al worker, persiste datos mediante Prisma y PostgreSQL, actualiza ventanas de métricas y alertas en una transacción y publica eventos mediante Socket.IO. El acceso al dashboard y a las evidencias requiere JWT.
3. **Frontend Next.js:** presenta indicadores, historial filtrable, recortes de matrícula y edición de los puntos de calibración.
4. **Infraestructura:** Docker Compose define PostgreSQL, backend, frontend y un worker activado mediante perfil. Un volumen compartido almacena evidencias.

## Contrato de evento

El worker envía lotes a `POST /api/v1/telemetry/events/batch` con `X-Worker-Id` y `X-Worker-Token`. Ejemplo de un elemento de `events`:

```json
{
  "event_id": "ec29a783-8121-40a8-a952-21c05ce98cbe",
  "worker_id": "worker-video-01",
  "intersection_id": "int-01",
  "camera_id": "cam-01",
  "source_mode": "VIDEO_FILE",
  "source_file": "semaforo_norte_01.mp4",
  "video_time_sec": 42.8,
  "captured_at": "2026-12-05T21:45:12.340Z",
  "traffic_light_phase": "GREEN",
  "lane": 1,
  "tracking": {
    "track_id": 104,
    "frames_observed": 16,
    "entry_at": "2026-12-05T21:45:11.640Z",
    "exit_at": "2026-12-05T21:45:12.340Z"
  },
  "vehicle": { "type": "CAR", "confidence": 0.93 },
  "plate": {
    "text": "AB123CD",
    "raw_text": "AB123CD",
    "confidence": 0.88,
    "is_valid_format": true,
    "snapshot_url": "/api/v1/evidences/2026-12-05/int-01/evt_104_plate.jpg"
  },
  "speed": {
    "value_kmh": 48.34,
    "method": "homography",
    "distance_meters": 9.4,
    "elapsed_seconds": 0.7,
    "confidence": 0.85
  }
}
```

Matrícula, velocidad, fase y carril pueden omitirse si no están disponibles. El worker actual no infiere fase ni carril. La velocidad se calcula como distancia en metros / tiempo en segundos × 3,6.

## Estado de la primera implementación

- La fuente implementada es un archivo local; RTSP sigue pendiente.
- El modelo predeterminado de vehículos no distingue `VAN` de `CAR`. Para ALPR el operador debe proporcionar un modelo YOLO de matrículas y los pesos de EasyOCR.
- La calibración se introduce como JSON y debe copiarse al worker; todavía no existe selección visual sobre un fotograma ni sincronización automática.
- El tiempo transcurrido usa el índice de frame y los FPS del archivo. Si no se proporciona `--start-time`, la fecha se basa en el inicio del procesamiento, no en la captura real.
- Los reintentos se realizan durante el procesamiento y en el siguiente arranque. La idempotencia protege el reenvío de un evento, pero volver a procesar el mismo video crea eventos nuevos.
- El indicador de confianza de velocidad se basa en la cantidad de observaciones; no representa incertidumbre metrológica. Se requiere validación independiente antes de utilizar los resultados para sanciones.
- El historial muestra como máximo 100 eventos. Las tarjetas agregan las últimas 60 ventanas disponibles, que no necesariamente corresponden a los últimos 60 minutos.

## Puesta en marcha

Consulte [README.md](README.md) para configurar las credenciales, iniciar Docker Compose, proporcionar la calibración y ejecutar el worker. Copie `.env.example` a `.env` y sustituya los valores de ejemplo por secretos propios antes de iniciar.

## Verificación y trabajo pendiente

Se verificaron la sintaxis Python, la configuración de Compose y una prueba de persistencia y reintentos de la cola. La compilación de frontend y backend y la prueba integral con Docker, PostgreSQL, modelos y videos reales aún requieren ejecución en un entorno con dependencias disponibles y Docker iniciado.

Antes de producción se necesitan pruebas de precisión y carga, modelos ALPR evaluados, supervisión continua de la cola, paginación, gestión de usuarios y secretos, HTTPS, políticas de retención y una interfaz visual de calibración.

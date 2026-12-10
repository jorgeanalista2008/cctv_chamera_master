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

Para transmisiones en vivo el worker usa por defecto una entrada de inferencia de 416 px y un hilo de CPU por cámara. El video anotado y los puntos de calibración siguen usando las dimensiones originales del fotograma. `--inference-size 640` puede recuperar detalle en vehículos o peatones pequeños a costa de velocidad, y `--inference-threads` permite ajustar el paralelismo. `--stream-fps` limita cuántos fotogramas anotados se envían por segundo.

El modelo de vehículos predeterminado es `yolo11n.pt`, descargado por Ultralytics al primer uso. Para ALPR se necesita un modelo YOLO **específico para detección de matrículas**, proporcionado por el operador, con `--plate-model` o `PLATE_MODEL`; EasyOCR descargará sus pesos al primer uso. Sin ese modelo se registran vehículos sin matrícula ni evidencia. Configure `PLATE_COUNTRY=VE` para Venezuela o `PLATE_REGEX` para aplicar un patrón propio. El perfil general comprueba entre 5 y 10 caracteres alfanuméricos. COCO no distingue VAN de CAR; no se infiere VAN sin un modelo de clases adecuado.

El worker estima la velocidad media entre la primera observación y el cruce del segmento de salida. Usa el pie de la caja, proyectado al plano de la carretera, e interpola el punto y el instante de cruce. En archivos usa el índice y los FPS nominales. En vivo usa timestamps de video de OpenCV cuando están disponibles y permiten calcular el intervalo. La confianza refleja la cantidad de observaciones. Valide la precisión con una referencia independiente, especialmente antes de usarla para sanciones.

Para identificar cruces en rojo en una grabación, guarde las fases observadas del semáforo que controla el acceso en un JSON de intervalos en segundos desde el inicio del video. Cada intervalo incluye su inicio y excluye su fin. Ejemplo de formato:

```json
[{"start":0,"end":12.5,"phase":"GREEN"},{"start":12.5,"end":15,"phase":"YELLOW"},{"start":15,"end":27,"phase":"RED"}]
```

Agregue `--phase-timeline /data/phases.json --crossing-direction positive` al comando para video local sin `--loop`. Use `positive` cuando el vehículo termine del lado positivo del producto cruzado de la línea orientada del primer extremo al segundo, o `negative` en sentido inverso. Para una línea horizontal dibujada de izquierda a derecha, `positive` corresponde al cruce hacia abajo en la imagen. Los huecos se guardan con fase desconocida. Se requiere un registro de fases sincronizado y una calibración medida para que el resultado represente la intersección real.


El archivo del worker admite `exitLines` para varios segmentos y `signalRegions` con un recorte `[x1,y1,x2,y2]` o `null` por segmento. El recorte debe contener únicamente el cabezal que controla el movimiento observado. El worker compara colores en tres fotogramas consecutivos y guarda una fase desconocida ante cambios, ambigüedad o un recorte sin configurar. La lectura por color requiere validación con la cámara real. Cuando los segmentos son solo marcas visuales y faltan mediciones del pavimento, use `"measureSpeed": false` para contar sin calcular km/h. Los segmentos y recortes de semáforos se pueden dibujar y guardar en el calibrador de la cámara.

Los eventos se insertan en una cola SQLite persistente antes del envío. Se reintentan durante el procesamiento y al siguiente arranque; para reintentar después de terminar un video, vuelva a ejecutar el worker. El volumen `worker/data` conserva la cola. Cada ejecución nueva vuelve a analizar el archivo y crea eventos nuevos: la idempotencia cubre reintentos de un mismo evento, no reprocesamientos completos. Las capturas se guardan en el volumen compartido y se sirven solamente con JWT. Proteja el acceso al almacenamiento y defina una política de retención apropiada.

Configure en **Cámaras** el límite de velocidad señalizado en el tramo, en km/h. Las mediciones que superen ese valor generan una alerta. Las cámaras sin límite propio y los eventos de cámaras sin registrar usan `SPEED_LIMIT_KMH` (60 km/h por defecto). El API de lectura está protegido por JWT; el lote usa `X-Worker-Id` y `X-Worker-Token`. El primer arranque crea el usuario inicial en PostgreSQL con un hash scrypt a partir de las variables del entorno. La contraseña de un usuario ya creado se conserva en PostgreSQL al reiniciar. El panel conserva la sesión en la misma pestaña al recargar hasta que expire el token o se cierre la sesión. El historial admite filtros por matrícula, vehículo, velocidad mínima, cámara y fase del semáforo, con páginas de 10, 20 o 50 eventos. Las tarjetas agregan las últimas 60 ventanas disponibles, que pueden pertenecer a distintas intersecciones y no necesariamente a los últimos 60 minutos. Los eventos en tiempo real requieren conexión Socket.IO.

## Lectura de placas en Venezuela

Con `PLATE_COUNTRY=VE`, el worker reconoce como compatibles con el perfil los formatos ordinarios de automóviles particulares (`AB123CD`, placa de 300 × 150 mm) y motocicletas (`AB1C23D`, placa de 200 × 150 mm). Las coincidencias se basan en la secuencia de letras y números de la Resolución N.º 050. Las lecturas de otras series, incluidas placas especiales y de servicio, se conservan con su recorte para revisión. [Resolución N.º 050, Gaceta Oficial N.º 38.944](https://es.scribd.com/document/558091437/GO-38944-del-03-06-2008-Res-050-Formato-caracteristicas-clasificacion-y-vigencia-de-las-placas-identificadoras)

El historial conserva la placa candidata, la lectura original, la confianza OCR y el recorte. La API de alertas adjunta esos mismos datos desde el evento asociado. El recorte se toma del fotograma original de la cámara. Después de cambiar la cámara, el encuadre o la resolución, vuelva a calibrar el tramo con la nueva imagen y compruebe la lectura de placas con grabaciones del sitio, tanto de día como de noche.

Use el límite aplicable al tramo y gestione las detecciones como alertas para revisión. El artículo 48 de la Ley de Transporte Terrestre atribuye el control de velocidad a las autoridades competentes. El artículo 174 contempla medios técnicos aprobados por el INTT en el supuesto que regula. [Ley de Transporte Terrestre, Gaceta Oficial N.º 38.985](https://www.tradex.com.ve/wp-content/uploads/2019/06/Ley-de-Transporte-Terrestre-2008.pdf)

## Registro de cámaras y calibración

En el panel, registre un código único, el enlace RTSP o HTTP(S) y la ubicación. El selector de la emisión cambia la cámara, su historial, los indicadores de la última hora y la calibración del editor. El worker puede mostrar la vista previa de una cámara sin calibración. Guarde sus puntos y líneas y reinicie el worker para registrar cruces. El código de la cámara también se usa en el historial.

```sh
docker compose --profile worker run --rm -e CAMERA_ID=cam-02 worker
```

El worker usa el enlace y la calibración guardados para ese código y los vuelve a cargar en cada arranque. Inicie un worker por cámara que desee procesar. Para varias cámaras, configure un archivo de cola distinto con `--outbox` y conserve el volumen de datos. En Calibración visual, congele un fotograma o abra una imagen de la misma cámara a la resolución del video. Dibuje cada línea arrastrando entre sus extremos. Para asociar un semáforo, seleccione la línea y encierre el cabezal que controla ese cruce. Para estimar velocidad, marque las cuatro esquinas de un tramo rectangular y anote su ancho y largo medidos. Los comandos con video y archivo de calibración explícitos siguen disponibles.

### Semáforos y peatones

En Calibración visual, seleccione cada línea y elija si corresponde a vehículos o peatones. Para peatones, dibuje la línea atravesando el paso peatonal y encierre solo el cabezal que controla ese paso. El lector espera una indicación blanca de paso y una mano naranja de espera. Una señal tapada, dudosa o cambiante queda como desconocida. Para vehículos, encierre el cabezal rojo, amarillo y verde que controla el cruce.

Guarde la configuración y reinicie el worker de esa cámara para aplicar las marcas. El calibrador muestra los estados recientes reportados por el worker. El historial identifica al peatón, la línea que cruzó, la fase observada y su dirección aproximada en la imagen. Las lecturas por color deben comprobarse con la imagen real de cada cámara.

### Carriles y cambios restringidos

En **Calibración visual**, congele un fotograma, pulse **Dibujar carril** y marque el contorno de cada carril en orden. Use nombres distintos y dibuje carriles contiguos sin superponerlos. El worker registra el cambio cuando confirma al mismo vehículo en el carril de destino.

Para un tramo con una restricción verificada, elija **Tramo restringido**, seleccione origen y destino, y trace el segmento exacto sobre la separación entre ambos. Configure otra regla si la restricción también aplica en el sentido inverso. Una trayectoria que atraviesa ese segmento en el sentido configurado genera una **posible infracción** para revisión. El worker adjunta, cuando están disponibles, dos fotogramas y la trayectoria observada. Guarde los cambios y reinicie el worker de esa cámara.

## Desarrollo

- Backend: `cd backend; npm install; npx prisma generate; npm run build`; aplique migraciones con `npx prisma migrate deploy` contra PostgreSQL.
- Frontend: `cd frontend; npm install; npm run build`.
- Worker: Python 3.11 o superior, `pip install -r worker/requirements.txt`.

Para producción faltan, entre otros, HTTPS y gestión de usuarios/secretos, paginación, retención, calibración asistida sobre imágenes, selección y evaluación de modelos ALPR, supervisión continua de la cola y pruebas con videos y condiciones de cámara reales.

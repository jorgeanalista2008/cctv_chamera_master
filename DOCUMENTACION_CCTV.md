# Monitor CCTV de tráfico vehicular

Documentación consolidada al **9 de diciembre de 2026**. Describe la implementación actual y la última prueba local. El destino previsto del proyecto es Venezuela.

## Alcance

El sistema analiza cámaras IP por RTSP, emisiones HTTP(S) o de YouTube en vivo y archivos de video locales. Detecta y sigue vehículos y peatones, estima velocidad en tramos calibrados y guarda eventos de cruce y cambios de carril. El panel permite ver el video anotado, consultar el historial y revisar posibles faltas con la evidencia disponible.

## Arquitectura

| Componente | Función |
|---|---|
| Worker Python | OpenCV lee el video. YOLO detecta objetos y ByteTrack mantiene sus trayectorias. El worker estima la velocidad, anota el video y, con el detector opcional, lee matrículas mediante EasyOCR. |
| Backend NestJS | Autentica usuarios y workers, recibe eventos y fotogramas JPEG, retransmite video MJPEG y avisa de nuevos eventos por Socket.IO. Prisma gestiona el acceso a PostgreSQL y las migraciones. |
| Panel Next.js | Video en vivo, gestión de cámaras, calibración visual, historial, pestaña **Faltas**, gestión de cuentas y configuración de correo. |
| PostgreSQL | Cámaras, calibraciones, cuentas, eventos, matrículas, alertas, métricas y cola de correo. El volumen de Compose es `postgres_data`. |
| SQLite y evidencias | Cada worker conserva sus pendientes en un archivo de cola. Los recortes y las imágenes de evidencia se guardan en el volumen compartido `evidences`. |

El worker inserta los eventos en SQLite antes de enviarlos en lotes. El backend guarda el evento, la alerta correspondiente y sus métricas en una transacción. Un reenvío conserva el mismo ID de evento y se procesa de forma idempotente. Reprocesar un video genera eventos nuevos.

## Puesta en marcha local

1. Para una instalación nueva, copia `.env.example` a `.env` y sustituye los valores de ejemplo por credenciales propias. Conserva el `.env` existente cuando retomes esta instalación.
2. Configura `POSTGRES_PASSWORD`, `JWT_SECRET`, `DASHBOARD_USER`, `DASHBOARD_PASSWORD` y `WORKER_TOKEN`. El backend y el worker deben compartir `WORKER_ID` y `WORKER_TOKEN`.
3. Levanta los servicios y abre [el panel local](http://localhost:3000/). El backend se publica en el puerto 3001. Su contenedor aplica las migraciones de Prisma antes de iniciar.

```sh
docker compose up -d --build --wait db backend frontend
docker compose --profile worker build worker
```

4. En **Cámaras**, registra un código único, la ubicación, la URL de video y el límite de velocidad del tramo en km/h. Arranca un worker por cámara y asigna un archivo SQLite distinto a cada uno. Para usar la URL y la calibración guardadas en el panel, omite los argumentos explícitos de fuente y calibración.

```sh
docker compose --profile worker run --rm -e CAMERA_ID=cam_usa_2 \
  -e PLATE_COUNTRY=VE worker python -m traffic_worker \
  --model /data/yolo11n.pt --outbox /data/cam_usa_2.db
```

El ejemplo usa el modelo de vehículos que se encuentra en `worker/data/yolo11n.pt`. Para retomar la última prueba con los mismos contenedores, ejecuta lo siguiente.

```sh
docker compose start db backend frontend
docker start cctv-cam-usa-2-live
```

El supervisor consulta el estado de la cámara periódicamente. **Pausar vigilancia** detiene el procesamiento de video y **Reactivar vigilancia** lo reanuda. El panel informa del estado, los últimos fotogramas, los FPS y la cola del worker cuando están disponibles.

Para analizar un archivo, colócalo en `videos/` y pásalo como argumento, por ejemplo `/videos/input.mp4`. Puedes especificar una calibración con `--calibration /data/calibration.json` y repetir el video con `--loop`. La lista de opciones de inferencia, transmisión y fases se encuentra en el [README](README.md).

## Cámaras y calibración

- En **Calibración visual**, congela un fotograma o abre una imagen de la misma cámara a la resolución real del video. Marca cuatro esquinas de un tramo rectangular y proporciona las dimensiones medidas del suelo para estimar velocidad mediante homografía.
- Dibuja las líneas de cruce y asigna el tipo vehicular o peatonal. Si necesitas observar la fase, encierra el cabezal del semáforo que controla ese movimiento. Los estados ambiguos se guardan como desconocidos.
- Para registrar cambios de carril, dibuja los contornos de los carriles. Para detectar un posible cambio restringido, marca el segmento exacto de la separación y especifica el carril de origen y el de destino.
- Guarda la calibración y reinicia el worker para cargarla. Una cámara sin calibración puede mostrar una vista previa. Después de sustituir la cámara o ajustar su resolución, posición o encuadre, recalibra las marcas sobre la nueva imagen.
- La velocidad se estima a partir del desplazamiento del vehículo sobre el plano calibrado. Durante el seguimiento se muestra una estimación provisional. El evento guarda la velocidad calculada en el cruce. Para conteo sin medición, desactiva `measureSpeed` en la calibración.

## Velocidad, historial y faltas

En **Cámaras → Editar**, configura el límite correspondiente al tramo. Si el campo queda vacío, se aplica `SPEED_LIMIT_KMH`, cuyo valor predeterminado es 60 km/h. El supervisor aplica los cambios del límite reiniciando el proceso de análisis de esa cámara.

Cuando la estimación supera el límite, la **vista anotada** pinta el recuadro de rojo y muestra **EXCESO DE VELOCIDAD**. Al registrar el evento de cruce, el backend compara la velocidad medida con el límite efectivo y guarda la alerta `SPEEDING` vinculada al evento cuando lo supera.

- **Historial → Eventos** muestra los registros de la cámara seleccionada.
- **Historial → Faltas** muestra los excesos de velocidad guardados de esa cámara. Cada fila incluye la fecha UTC, el vehículo, la velocidad y, cuando existen, la matrícula y su recorte. Cambiar el límite actual conserva la clasificación de las faltas anteriores.
- El historial admite filtros por matrícula, vehículo, velocidad mínima, fase, maniobra y fechas UTC, con paginación de 10, 20 o 50 eventos en el panel.
- El backend también registra alertas de posible cambio de carril restringido y cruce en rojo. La pestaña **Faltas** filtra por exceso de velocidad.

## Matrículas en Venezuela

Para habilitar la lectura, configura `PLATE_COUNTRY=VE` y coloca un modelo YOLO específico de matrículas en `worker/data/`. Indica la ruta dentro del contenedor mediante `PLATE_MODEL`, por ejemplo `/data/plate.pt`, o usa `--plate-model`. EasyOCR obtiene sus pesos al inicializarse. `PLATE_REGEX` permite aplicar un patrón personalizado en lugar del perfil por país.

| Tipo de vehículo | Formato ordinario comprobado por el perfil | Dimensión de referencia |
|---|---|---|
| Automóvil particular | `AB123CD` | 300 × 150 mm |
| Motocicleta | `AB1C23D` | 200 × 150 mm |

El perfil comprueba la estructura de estas dos series. Las lecturas que quedan fuera del patrón se conservan para revisión. El evento mantiene el texto normalizado, el texto original del OCR, la confianza, el indicador de formato y el recorte del fotograma original. La alerta permite recuperar estos datos a través del evento vinculado. [Resolución N.º 050, Gaceta Oficial N.º 38.944](https://es.scribd.com/document/558091437/GO-38944-del-03-06-2008-Res-050-Formato-caracteristicas-clasificacion-y-vigencia-de-las-placas-identificadoras)

En Venezuela, el artículo 48 de la Ley de Transporte Terrestre atribuye el control de velocidad a las autoridades competentes. El artículo 174 contempla medios técnicos aprobados por el INTT en el supuesto que regula. El panel registra detecciones para revisión. La coincidencia de formato sirve para orientar la revisión de la lectura OCR. [Ley de Transporte Terrestre, Gaceta Oficial N.º 38.985](https://www.tradex.com.ve/wp-content/uploads/2019/06/Ley-de-Transporte-Terrestre-2008.pdf)

## Accesos, correo y API

Las cuentas del panel usan JWT y pueden tener rol `ADMIN` o `VIEWER`. La administración del panel permite gestionar cámaras, calibraciones y cuentas. El worker se autentica por separado. El navegador puede solicitar un token temporal para ver el stream.

**Alertas por correo** permite configurar SMTP y enviar una prueba. El backend encola avisos de posibles faltas para fuentes en vivo cuando los avisos están habilitados.

| Ruta bajo `/api/v1` | Uso |
|---|---|
| `POST /auth/login` | Inicio de sesión y emisión de JWT. |
| `GET /cameras`, `POST /cameras`, `PATCH /cameras/:camera` | Listar, registrar y actualizar cámaras. |
| `GET /worker/cameras/:camera`, `POST /worker/cameras/:camera/status` | Configuración de la cámara y reporte de estado del worker. |
| `GET /calibrations/:camera`, `PUT /calibrations/:camera` | Consultar y guardar calibración. |
| `POST /telemetry/events/batch` | Recibir lotes de eventos con `X-Worker-Id` y `X-Worker-Token`. |
| `POST /telemetry/frames/:camera`, `GET /stream/:camera` | Recibir fotogramas JPEG y emitir video MJPEG. |
| `GET /events?camera=cam_usa_2&violation=speeding&page=1&pageSize=20` | Consultar los excesos guardados de una cámara. |
| `GET /alerts`, `GET /metrics` | Consultar alertas recientes y métricas. |
| `GET /evidences/:date/:intersection/:file` | Obtener una imagen de evidencia con autenticación del panel. |

## Acceso temporal y apagado

Para servir el panel y la API por la misma dirección, reconstruye el frontend con `NEXT_PUBLIC_API_URL=/`. Next.js reenvía las peticiones de API y Socket.IO al backend.

```sh
NEXT_PUBLIC_API_URL=/ docker compose up -d --build --no-deps frontend
```

Si ya existe el contenedor local de demostración, `docker start cctv-demo-tunnel` abre el Quick Tunnel y `docker logs --since 1m cctv-demo-tunnel` muestra la URL HTTPS asignada. El enlace público tiene un nombre temporal que cambia al crear otro túnel. El panel sigue requiriendo inicio de sesión. [Quick Tunnels de Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Para cerrar la demostración y detener los servicios conservando los volúmenes, usa los nombres de los contenedores de esta instalación.

```sh
docker stop cctv-demo-tunnel cctv-cam-usa-2-live
docker compose stop frontend backend db
```

## Última prueba y pendientes

- `cam_usa_2` quedó configurada con **15 km/h** y medición de velocidad habilitada. Se limpió el historial de prueba y se verificó que el worker volvió a procesar con el nuevo límite.
- Se verificaron la compilación del backend y del panel, las **11 pruebas del worker**, la respuesta del panel y la consulta de **Faltas** contra alertas persistidas. También se comprobó el cambio de color con velocidades de prueba por debajo, en el límite y por encima.
- El enlace público y los servicios quedaron apagados al terminar la demostración.
- Para validar la lectura en campo, falta configurar el modelo detector de matrículas y comprobar la identificación y el recorte con grabaciones reales de día y de noche. Al instalar la cámara de mayor resolución, vuelve a calibrar y valida las estimaciones de velocidad con una referencia independiente.

## Guías del repositorio

- [README técnico](README.md) para ejemplos de fuentes, cálculo de velocidad, fases de semáforo y opciones del worker.
- [Despliegue y traslado local](DESPLIEGUE_LOCAL.md) para instalación de Docker, respaldo, restauración y operación.
- [Equipo local](EQUIPO_LOCAL_CCTV.md) para hardware, GPU y pruebas de aceptación.
- [Worker en Hostinger](DESPLIEGUE_WORKER_HOSTINGER.md) para separar el procesamiento remoto del panel y la base locales.
- [Documento de la primera implementación](DOCUMENTACION_SISTEMA.md) para el objetivo inicial y un ejemplo del contrato de evento. Las capacidades actuales se describen en este documento consolidado.

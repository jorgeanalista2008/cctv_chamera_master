# Despliegue y traslado local del monitor CCTV

Esta guía usa Ubuntu 24.04 x86-64 como referencia y Docker Compose para ejecutar PostgreSQL, la API, el panel y los workers en una sola máquina. Los comandos se ejecutan en Bash desde la raíz del repositorio, salvo donde se indica.

## Estado al 8 de diciembre de 2026

- La revisión partió de `main` en `ea068f1`. El código ya contiene registro de cámaras, calibración visual, historial paginado y recuperación de envíos mediante SQLite.
- Compose validó la configuración y pasaron las 10 pruebas del worker. En el equipo de origen, PostgreSQL, el panel y el backend estaban detenidos. El último código de salida del backend era 137, con causa sin confirmar.
- Queda por probar el arranque en destino, la restauración de datos, el acceso a las cámaras reales y la generación de eventos y evidencias. Para operación continua quedan por comprobar el reinicio automático, la recuperación ante caídas de red y el rendimiento con todas las fuentes activas.
- Para uso sostenido siguen pendientes la retención de datos y evidencias, la supervisión de las colas, la gestión de usuarios y secretos y HTTPS si se necesita acceso fuera de la máquina. Si se usará lectura de matrículas, hay que aportar un modelo específico y evaluar su precisión. Los resultados de velocidad, fases y cambios de carril requieren validación con referencias de campo.

## 1. Preparar la máquina destino

Instala Docker Engine y el complemento Docker Compose v2. Verifica que el usuario operador puede usar Docker y que el equipo tiene conectividad a las fuentes RTSP o web. La primera compilación descarga imágenes y dependencias. Si se usará una GPU NVIDIA, prepara el controlador y el NVIDIA Container Toolkit según la guía de equipo. [Equipo local y configuración GPU](EQUIPO_LOCAL_CCTV.md#configuración-de-software-y-arranque-local)

```bash
docker version
docker compose version
df -h .
```

Comprueba que los puertos TCP 3000 y 3001 estén libres. PostgreSQL se comunica por la red interna de Docker. Compose publica 3000 y 3001 en las interfaces del host. Para un panel accesible exclusivamente desde esa máquina, cambia los mapeos de `ports` en la copia local a `127.0.0.1:3000:3000` y `127.0.0.1:3001:3001` antes de levantar los servicios.

## 2. Elegir qué copiar

| Componente | Qué trasladar |
| --- | --- |
| Código | Copia la carpeta del proyecto o clona su repositorio privado en la revisión revisada. Si clonas, copia también esta guía mientras sea un archivo local. |
| Configuración | Copia `.env` por un medio privado si conservas la configuración actual. Para una instalación limpia, parte de `.env.example`. |
| Cámaras, calibraciones del panel, usuarios e historial | Exportación lógica de PostgreSQL. |
| Imágenes de evidencia | Archivo del volumen Docker `evidences` del mismo corte que la base. |
| Colas, modelo y configuración manual | Directorio `worker/data/`. Se encontraron `cam_usa.db`, `cam_usa_2.db`, `outbox.db`, `yolo11n.pt` y `calibration.json`. Conserva los nombres de las colas. |
| Videos y referencias | Directorio `videos/`. En el origen contiene una imagen y un JSON de calibración de referencia. Para una prueba con archivo, aporta un video reproducible. |

Una transferencia por Git omite `.env`, `worker/data/` y `videos/`. Los datos de los volúmenes Docker se exportan en el paso siguiente. Incluye cualquier configuración Compose adicional que use tu instalación. Conserva el respaldo en almacenamiento privado porque puede contener credenciales de cámara, matrículas e imágenes.

## 3. Exportar la instalación actual

Para una instalación limpia, pasa al paso 4. Para el traslado completo, agenda un corte de escritura y detén cada worker productor en el origen, incluidos los remotos si los hay. Usa `docker ps` para ubicarlos. Mantén detenidos los productores hasta comprobar el destino. Si necesitas reactivar el origen, detén primero los workers del destino.

En el origen, levanta solo PostgreSQL si está apagado. Espera que figure como saludable. Conserva el backend detenido durante la exportación. El contenedor auxiliar del paso siguiente usa la imagen del backend para leer el volumen y crea el archivo en el host.

```bash
docker compose up -d db
docker compose ps db
docker compose stop backend
umask 077
respaldo="$(mktemp -d "$PWD/../respaldo-cctv-XXXXXXXX")"

docker compose exec -T db pg_dump -U traffic -d traffic -Fc > "$respaldo/traffic.dump"
docker compose exec -T db pg_restore -l < "$respaldo/traffic.dump" > /dev/null

docker compose run --rm --no-deps -T backend tar -C /evidences -czf - . > "$respaldo/evidences.tar.gz"
tar -tzf "$respaldo/evidences.tar.gz" > /dev/null

tar -czf "$respaldo/archivos-locales.tar.gz" .env worker/data videos
tar -tzf "$respaldo/archivos-locales.tar.gz" > /dev/null

(cd "$respaldo" && sha256sum traffic.dump evidences.tar.gz archivos-locales.tar.gz > SHA256SUMS)
printf '%s\n' "$respaldo"
```

Comprueba que cada comando termina correctamente antes de seguir. Si también existe un almacén de evidencias en un worker remoto, recógelo aparte conservando las rutas bajo el directorio de evidencias. Transfiere el código y la carpeta del respaldo por un medio privado. El corte también debe incluir las colas remotas que todavía tengan eventos pendientes.

## 4. Configurar y restaurar en destino

**Instalación limpia.** Ejecuta `cp -n .env.example .env` y edita `.env`. Cambia `POSTGRES_PASSWORD`, `JWT_SECRET`, `DASHBOARD_PASSWORD` y `WORKER_TOKEN`. Puedes generar valores hexadecimales con `openssl rand -hex 32`. Usa una contraseña de PostgreSQL apta para URL porque Compose la inserta directamente en `DATABASE_URL`. El primer inicio crea el usuario del panel a partir de `DASHBOARD_USER` y `DASHBOARD_PASSWORD`.

**Traslado.** En una copia nueva del proyecto, apunta al respaldo copiado, valida integridad y recupera los archivos locales.

```bash
respaldo=/ruta/al/respaldo-cctv
(cd "$respaldo" && sha256sum -c SHA256SUMS)
tar -xzf "$respaldo/archivos-locales.tar.gz"
```

En una restauración, las credenciales del panel son las de los usuarios guardados en PostgreSQL. Cambiar `DASHBOARD_PASSWORD` en `.env` solo afecta la creación inicial de un usuario. Configura el secreto y la contraseña de PostgreSQL antes de inicializar el volumen del destino.

En ambos casos ejecuta `chmod 600 .env` y `mkdir -p worker/data videos`. Si abrirás el panel en el equipo destino, conserva `CORS_ORIGIN=http://localhost:3000` y `NEXT_PUBLIC_API_URL=http://localhost:3001`. Si abrirás el panel desde otro equipo, usa la IP o nombre LAN del destino en ambas variables. Por ejemplo, `CORS_ORIGIN=http://192.168.1.50:3000` y `NEXT_PUBLIC_API_URL=http://192.168.1.50:3001`. Permite esos puertos solo a los clientes necesarios. Si cambia la URL pública, recompila el frontend porque Next.js incorpora esa variable al construirlo.

**Solo para traslado.** Ejecuta estos comandos sobre una base y un volumen de evidencias nuevos en el destino, antes de arrancar el backend. Espera a que PostgreSQL esté saludable antes de restaurar.

```bash
docker compose --profile worker config -q
docker compose build backend
docker compose up -d db
docker compose ps db
docker compose exec -T db pg_restore -U traffic -d traffic \
  --no-owner --no-privileges --exit-on-error --single-transaction < "$respaldo/traffic.dump"
docker compose run --rm --no-deps -T backend tar -C /evidences -xzf - < "$respaldo/evidences.tar.gz"
```

## 5. Iniciar el panel y probar una cámara

```bash
docker compose --profile worker config -q
docker compose up -d --build db backend frontend
docker compose ps
docker compose logs --tail 80 backend frontend
curl -fsS http://localhost:3000/ -o /dev/null
curl -sS -o /dev/null -w 'API HTTP %{http_code}\n' http://localhost:3001/api/v1/cameras
docker compose --profile worker build worker
```

En la API, espera HTTP 401 para la consulta sin sesión. El backend aplica las migraciones al arrancar. Abre el panel en el puerto 3000, inicia sesión y confirma que las cámaras restauradas aparecen. Para una instalación limpia, registra la cámara y su fuente en el panel.

Prueba primero una sola cámara con su código real. Este ejemplo usa `cam_usa_2` y el modelo que se halló en el origen.

```bash
docker compose --profile worker run --rm --no-deps \
  -e CAMERA_ID=cam_usa_2 worker python -m traffic_worker \
  --model /data/yolo11n.pt --outbox /data/cam_usa_2.db
```

Si no copiaste ese modelo, omite `--model /data/yolo11n.pt` para que Ultralytics pueda descargar el modelo predeterminado con acceso a internet. El worker carga al arrancar el enlace y la calibración guardados para la cámara. Si la cámara aún no tiene calibración, confirma la vista previa, guarda los puntos y líneas en **Calibración visual** y reinicia el worker. Para procesamiento de archivos, coloca el video en `videos/` y pasa su ruta `/videos/archivo.mp4` junto a `--calibration /data/archivo.json` con una calibración correspondiente a ese video.

Inicia las demás cámaras una por una y asigna una cola por cámara. Para la configuración documentada, los pares restantes son `cam_usa → /data/cam_usa.db` y `cam-01 → /data/outbox.db`. Si se usa aceleración NVIDIA, valida CUDA en la imagen del worker antes de repetir la prueba con la configuración GPU. [Arranque con GPU](EQUIPO_LOCAL_CCTV.md#2-arrancar-una-cámara-y-luego-las-demás)

## 6. Aceptación y operación continua

Una vez validada la cámara, detén su contenedor de prueba con Ctrl+C. Para dejarla funcionando al reiniciar el host, crea un contenedor con nombre fijo y asigna una política de reinicio. Repite con el código, nombre y cola de cada cámara. Asegúrate de que el servicio Docker arranca con el sistema.

```bash
docker compose --profile worker run -d --no-deps --name cctv-cam-usa-2 \
  -e CAMERA_ID=cam_usa_2 worker python -m traffic_worker \
  --model /data/yolo11n.pt --outbox /data/cam_usa_2.db
docker update --restart unless-stopped cctv-cam-usa-2
docker logs --tail 40 cctv-cam-usa-2
```

Para hacer persistente la política del panel, el backend y la base, agrega `restart: unless-stopped` a cada uno de los tres servicios en la copia local de `docker-compose.yml` y aplica con `docker compose up -d db backend frontend`. Si se recrea un contenedor de cámara para actualizar su imagen o argumentos, vuelve a asignar su política de reinicio.

- [ ] El panel permite iniciar sesión. Tras una restauración se ven cámaras, calibraciones e historial, y se puede abrir una evidencia anterior.
- [ ] Cada cámara muestra video anotado y genera eventos nuevos al cruzar una línea calibrada. Revisa que cada evento llegue al historial de la cámara correcta.
- [ ] Cada worker conserva su cola al perder acceso a la API y la vacía al recuperar la conexión. Comprueba que los reenvíos no dupliquen eventos.
- [ ] Con todas las cámaras activas, mide FPS anotados, retraso, CPU, GPU si aplica y espacio en disco. El objetivo inicial documentado para el equipo local es al menos 8 FPS anotados sostenidos por cámara en una prueba de una hora. [Pruebas de aceptación](EQUIPO_LOCAL_CCTV.md#pruebas-de-aceptación-antes-de-declarar-el-equipo-listo)
- [ ] Reinicia el host y comprueba que Docker, el panel, el backend y los workers vuelvan a operar y que las cámaras publiquen de nuevo.
- [ ] Programa respaldos de PostgreSQL, evidencias y colas, y prueba una restauración. Conserva el origen disponible hasta validar el corte y guarda el respaldo fuera de la máquina que ejecutará el sistema.

Si el panel abre y la API falla desde otro equipo, revisa la URL compilada del frontend, el origen CORS y el acceso al puerto 3001. Si el backend se detiene al arrancar, consulta `docker compose logs backend` para comprobar migraciones y acceso a PostgreSQL. Si el worker responde con 404, verifica el código en **Cámaras**. Si responde con 401, valida que backend y worker usen el mismo `WORKER_ID` y `WORKER_TOKEN`.

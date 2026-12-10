# Despliegue y traslado local del monitor CCTV

Esta guía usa Ubuntu 24.04 x86-64 como referencia y Docker Compose para ejecutar PostgreSQL, la API, el panel y los workers en una sola máquina. Los comandos se ejecutan en Bash desde la raíz del repositorio, salvo donde se indica.

## Estado al 8 de diciembre de 2026

- La revisión partió de `main` en `ea068f1`. El código ya contiene registro de cámaras, calibración visual, historial paginado y recuperación de envíos mediante SQLite.
- Compose validó la configuración y pasaron las 10 pruebas del worker. En el equipo de origen, PostgreSQL, el panel y el backend estaban detenidos. El último código de salida del backend era 137, con causa sin confirmar.
- Queda por probar el arranque en destino, la restauración de datos, el acceso a las cámaras reales y la generación de eventos y evidencias. Para operación continua quedan por comprobar el reinicio automático, la recuperación ante caídas de red y el rendimiento con todas las fuentes activas.
- Para uso sostenido siguen pendientes la retención de datos y evidencias, la supervisión de las colas, la gestión de usuarios y secretos y HTTPS si se necesita acceso fuera de la máquina. Si se usará lectura de matrículas, hay que aportar un modelo específico y evaluar su precisión. Los resultados de velocidad, fases y cambios de carril requieren validación con referencias de campo.

## 0. Datos para retomar el trabajo en la otra máquina

Entrega esta guía junto con el proyecto. Si usamos un chat nuevo con Codex, indica la ruta de la copia y el último paso completado. Antes de ejecutar, confirma qué equipo es el **origen** y cuál es el **destino**. Los bloques del origen operan sobre el sistema actual. Los demás se ejecutan en el destino.

| Dato | Completar el día de la instalación |
| --- | --- |
| Modalidad | Instalación limpia / traslado con historial |
| Equipo destino | Nombre, CPU, RAM, GPU y disco elegido |
| Acceso al panel | Solo desde el destino / desde la LAN |
| Red | IP o nombre del destino y red de las cámaras |
| Código | Ruta del proyecto y revisión Git que se trasladará |
| Respaldo | Ruta privada, fecha del corte y resultado de la verificación |
| Cámaras | Código, productor actual, nombre del contenedor y archivo de cola |
| Avance | Último paso completado, resultado y bloqueo pendiente |

En el origen, registra la revisión con `git rev-parse HEAD` y revisa `git status --short`. Si hay cambios locales necesarios, copia también esos archivos. Comparte rutas y resultados de comprobación. Conserva los secretos, enlaces privados de cámara y credenciales en sus archivos de configuración.

## 1. Preparar la máquina destino

### 1.1. Instalar Ubuntu 24.04 LTS Desktop

Usa Ubuntu Desktop de 64 bits para abrir y calibrar las cámaras en el navegador del mismo equipo. Si el destino ya tiene Ubuntu 24.04 con acceso de administrador, pasa a la actualización del sistema.

1. Desde otro equipo, descarga la ISO **Ubuntu 24.04 LTS Desktop, amd64**. Escribe la ISO en un USB de al menos 16 GB con un creador de medios como Rufus o balenaEtcher. Comprueba qué unidad seleccionaste porque se borrará su contenido. [Descarga de Ubuntu 24.04 LTS](https://releases.ubuntu.com/24.04/) · [Instalación de Ubuntu Desktop](https://ubuntu.com/tutorials/install-ubuntu-desktop)
2. Conecta el destino por Ethernet, inserta el USB y abre el menú de arranque del equipo. Selecciona la entrada UEFI del USB. Elige **Probar Ubuntu** si quieres verificar que el sistema reconoce la red y el disco antes de instalar.
3. Abre **Instalar Ubuntu**. Selecciona idioma, teclado, zona horaria e instalación interactiva. Crea un usuario operador con acceso a `sudo` y anota el nombre del equipo.
4. Si el equipo será exclusivo para CCTV, elige **Borrar disco e instalar Ubuntu** solo después de confirmar el disco por modelo y tamaño, tener copia de su contenido y contar con autorización para borrarlo. Si hay que conservar un sistema o partición, define primero el esquema de instalación para ese equipo.
5. Completa la instalación, retira el USB cuando el instalador lo indique y arranca desde el disco interno. Abre Terminal y ejecuta.

```bash
sudo apt update
sudo apt upgrade
sudo apt install ca-certificates curl git openssl
sudo reboot
```

Tras volver a iniciar sesión, verifica la versión instalada, la arquitectura, la IP, la ruta de salida, el reloj y el espacio libre.

```bash
. /etc/os-release
printf '%s\n' "$PRETTY_NAME"
dpkg --print-architecture
hostname
ip -br address
ip route
timedatectl status
df -h /
free -h
```

Espera Ubuntu 24.04 y `amd64`. Confirma que el equipo tenga internet para construir imágenes y que tenga ruta a las cámaras. Si el panel se usará desde la LAN, reserva una dirección DHCP para el destino o usa un nombre DNS local estable. Para una cámara RTSP, prueba su fuente con un reproductor autorizado desde el destino y confirma después desde el worker. Para fuentes web, comprueba que el enlace siga disponible.

### 1.2. Instalar Docker Engine y Compose

En Ubuntu recién instalado, agrega el repositorio oficial de Docker con su clave. Si Docker ya existe, comprueba las versiones y los contenedores antes de sustituir paquetes. [Instalación oficial de Docker Engine para Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Cierra la sesión de Ubuntu y vuelve a entrar para que el cambio de grupo surta efecto. El grupo `docker` concede privilegios equivalentes a administrador. Agrégale únicamente el usuario autorizado para operar el equipo.

```bash
docker version
docker compose version
docker run --rm hello-world
ss -ltn '( sport = :3000 or sport = :3001 )'
```

Comprueba que `hello-world` termine correctamente y que los puertos 3000 y 3001 estén libres. Si la prueba de Docker falla por permisos, verifica la sesión con `id -nG` y el servicio con `systemctl status docker`.

### 1.3. Preparar NVIDIA si el equipo hará inferencia con GPU

En Ubuntu Desktop, abre **Software y actualizaciones → Controladores adicionales**, aplica un controlador NVIDIA recomendado compatible con la tarjeta y reinicia. Verifica `nvidia-smi` en el host. Instala el paquete `nvidia-container-toolkit` desde el repositorio estable de NVIDIA siguiendo su sección para Ubuntu con APT. Luego configura Docker y reinícialo antes de levantar el proyecto. [Instalación de NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)

```bash
nvidia-smi
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
```

Una vez copiado el proyecto y configurado `.env`, aplica el archivo complementario de GPU y ejecuta la prueba de CUDA dentro de la imagen del worker. Si la usas, incluye `-f docker-compose.yml -f docker-compose.gpu.yml` en cada comando Compose que cree un worker. [Archivo complementario y prueba CUDA](EQUIPO_LOCAL_CCTV.md#configuración-de-software-y-arranque-local)

## 2. Copiar el proyecto y elegir qué datos trasladar

En el destino, copia la carpeta del proyecto a una ruta fija o clona el repositorio privado con el acceso autorizado. Ejemplo para Bash. Sustituye los dos valores de ejemplo por la URL privada y la revisión acordada.

```bash
mkdir -p "$HOME/proyectos"
cd "$HOME/proyectos"
git clone URL_PRIVADA_DEL_REPOSITORIO cctv_chamera_master
cd cctv_chamera_master
git checkout REVISION_ACORDADA
git rev-parse HEAD
git status --short
```

Si copiaste la carpeta, entra en esa copia y verifica que contiene `docker-compose.yml`, `.env.example`, `backend/`, `frontend/` y `worker/`. Usa siempre esa ruta y el mismo nombre de proyecto de Compose para apuntar a los mismos volúmenes. Si el origen usa `-p`, `COMPOSE_PROJECT_NAME` o archivos Compose adicionales, registra con cuáles se levantó y usa su configuración efectiva al exportar.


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

Para una instalación limpia, pasa al paso 4. Para el traslado completo, agenda un corte de escritura y detén cada worker productor en el origen, incluidos los remotos si los hay. Usa `docker compose ps -a` y `docker ps -a` para ubicarlos. Registra cómo volver a arrancar cada productor antes de detenerlo. Si los productores son contenedores con nombre conocido, detenlos con `docker stop NOMBRE_DEL_CONTENEDOR` y verifica que ya figuren detenidos. Mantén detenidos los productores hasta comprobar el destino. Si necesitas reactivar el origen, detén primero los workers del destino.

En el origen, levanta solo PostgreSQL si está apagado. Espera que figure como saludable. Conserva el backend detenido durante la exportación. El contenedor auxiliar del paso siguiente usa la imagen del backend para leer el volumen y crea el archivo en el host.

```bash
docker compose up -d --wait db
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
(cd "$respaldo" && sha256sum -c SHA256SUMS) &&
  tar -xzf "$respaldo/archivos-locales.tar.gz"
```

En una restauración, las credenciales del panel son las de los usuarios guardados en PostgreSQL. Cambiar `DASHBOARD_PASSWORD` en `.env` solo afecta la creación inicial de un usuario. Configura el secreto y la contraseña de PostgreSQL antes de inicializar el volumen del destino.

En ambos casos ejecuta `chmod 600 .env` y `mkdir -p worker/data videos`. Edita `.env` con `nano .env`. Usa los valores de la tabla para comprobar la configuración sin imprimir los secretos.

| Variable | Uso |
| --- | --- |
| `POSTGRES_PASSWORD` | Contraseña de la base. Debe quedar definida antes del primer arranque del volumen. |
| `JWT_SECRET` | Firma de sesiones de la API. Si se cambia, vuelve a iniciar sesión. |
| `DASHBOARD_USER`, `DASHBOARD_PASSWORD` | Usuario inicial del panel. La base restaurada conserva sus usuarios. |
| `WORKER_ID`, `WORKER_TOKEN` | Identidad y credencial que API y worker deben compartir. |
| `CORS_ORIGIN` | Dirección exacta que el navegador usa para abrir el panel, con esquema y puerto. |
| `NEXT_PUBLIC_API_URL` | Dirección de la API accesible desde el navegador. |

**Solo desde el destino.** En `docker-compose.yml`, cambia el mapeo de `frontend` a `127.0.0.1:3000:3000` y el de `backend` a `127.0.0.1:3001:3001`. PostgreSQL queda en la red interna de Docker. Para abrir el panel localmente, conserva `CORS_ORIGIN=http://localhost:3000` y `NEXT_PUBLIC_API_URL=http://localhost:3001`.

**Desde la LAN.** Publica ambos puertos en la interfaz de la LAN, por ejemplo `192.168.1.50:3000:3000` y `192.168.1.50:3001:3001`. Usa la IP o nombre LAN del destino en ambas variables. Por ejemplo, `CORS_ORIGIN=http://192.168.1.50:3000` y `NEXT_PUBLIC_API_URL=http://192.168.1.50:3001`. Permite esos puertos solo a los clientes necesarios con los controles de red aplicables a Docker. Verifica desde un cliente autorizado y evita el reenvío de puertos desde internet. Si cambia la URL pública, recompila el frontend porque Next.js incorpora esa variable al construirlo. [Publicación de puertos y firewall de Docker](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

**Solo para traslado.** Ejecuta estos comandos sobre una base y un volumen de evidencias nuevos en el destino, antes de arrancar el backend. Espera a que PostgreSQL esté saludable antes de restaurar.

```bash
docker compose --profile worker config -q
docker compose build backend
docker compose up -d --wait db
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

Si vinculaste los puertos únicamente a la IP LAN, sustituye `localhost` por esa IP en las dos pruebas. En la API, espera HTTP 401 para la consulta sin sesión. El backend aplica las migraciones al arrancar. Abre el panel en el puerto 3000, inicia sesión y confirma que las cámaras restauradas aparecen. Para una instalación limpia, entra en **Cámaras**, registra un código único y la URL de la fuente, y guarda el registro. Usa ese código en `CAMERA_ID`. Comprueba que el encuadre coincida con la calibración de origen si restauraste la cámara.

Prueba primero una sola cámara con su código real. Este ejemplo usa `cam_usa_2` y el modelo que se halló en el origen.

```bash
docker compose --profile worker run --rm --no-deps \
  -e CAMERA_ID=cam_usa_2 worker python -m traffic_worker \
  --model /data/yolo11n.pt --outbox /data/cam_usa_2.db
```

Si no copiaste ese modelo, omite `--model /data/yolo11n.pt` para que Ultralytics pueda descargar el modelo predeterminado con acceso a internet. El worker carga al arrancar el enlace y la calibración guardados para la cámara. Si la cámara aún no tiene calibración, confirma la vista previa, guarda los puntos y líneas en **Calibración visual** y reinicia el worker. Para procesamiento de archivos, coloca el video en `videos/` y pasa su ruta `/videos/archivo.mp4` junto a `--calibration /data/archivo.json` con una calibración correspondiente a ese video.

Inicia las demás cámaras una por una y asigna una cola por cámara. Comprueba este inventario contra el origen antes del corte.

| Código en el panel | Cola en el contenedor | Nombre de contenedor sugerido |
| --- | --- | --- |
| `cam_usa_2` | `/data/cam_usa_2.db` | `cctv-cam-usa-2` |
| `cam_usa` | `/data/cam_usa.db` | `cctv-cam-usa` |
| `cam-01` | `/data/outbox.db` | `cctv-cam-01` |

Si se usa aceleración NVIDIA, valida CUDA en la imagen del worker antes de repetir la prueba con la configuración GPU. [Arranque con GPU](EQUIPO_LOCAL_CCTV.md#2-arrancar-una-cámara-y-luego-las-demás)

## 6. Aceptación y operación continua

Una vez validada la cámara, detén su contenedor de prueba con Ctrl+C. Para dejarla funcionando al reiniciar el host, crea un contenedor con nombre fijo y asigna una política de reinicio. Repite con el código, nombre y cola de cada cámara. Aplica la misma configuración de GPU y de modelo que pasó la prueba previa. Asegúrate de que el servicio Docker arranca con el sistema.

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

### Consultas de operación

Desde la raíz del proyecto. Sustituye el nombre de contenedor por el de la cámara que revisas.

```bash
docker compose ps
docker compose logs --tail 100 db backend frontend
docker ps -a --filter name=cctv-cam-
docker logs --tail 100 cctv-cam-usa-2
docker stats --no-stream
docker system df
df -h . /var/lib/docker
```

| Síntoma | Comprobación |
| --- | --- |
| Panel abre pero el navegador falla al consultar la API | Abre la consola de red del navegador. Verifica URL pública, puerto 3001, origen CORS exacto y recompilación de frontend. |
| Backend sale con 137 | Obtén el ID con `docker compose ps -aq backend` y consulta `docker inspect --format '{{.State.OOMKilled}} {{.State.ExitCode}}' ID_DEL_CONTENEDOR`. Si OOM figura como verdadero, revisa memoria y carga. Consulta también el registro del host si la causa sigue abierta. |
| Hay video anotado pero faltan cruces | Confirma que el worker cargue la calibración al arrancar, que el encuadre coincida y que la dirección del cruce corresponda a la línea guardada. Verifica los eventos con un cruce observado. |
| Crece la cola SQLite | Revisa los errores de envío del worker y la disponibilidad de la API. Conserva el archivo y sus acompañantes SQLite si existen. |
| Hay historial pero falla una evidencia restaurada | Comprueba que se restauró el archivo del mismo corte que la base y que el backend monta el volumen correcto en `/evidences`. |
| Tras un reinicio falta una cámara | Revisa el estado y los logs del contenedor y su política con `docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' NOMBRE_DEL_CONTENEDOR`. |

Para detener o arrancar un worker persistente ya creado, usa `docker stop NOMBRE_DEL_CONTENEDOR` o `docker start NOMBRE_DEL_CONTENEDOR`. Si cambiaste su imagen, sus variables o sus argumentos, conserva la cola y recrea el contenedor con el comando registrado en el paso 6. Para el mantenimiento de los tres servicios base usa `docker compose stop db backend frontend` con los productores ya detenidos. Conserva los volúmenes al detener el proyecto. `docker compose down -v` borra los volúmenes administrados por Compose.

### Cerrar el traslado o volver al origen

1. Registra la hora del corte, la revisión desplegada, las URLs del panel y la API, el nombre de cada contenedor y el resultado de la lista de aceptación. Conserva el respaldo verificado y las instrucciones de arranque del origen.
2. Si el destino falla antes de publicar datos nuevos, detén sus productores, comprueba sus estados, vuelve a levantar PostgreSQL, el backend y el panel en el origen y reactiva allí los productores registrados.
3. Si el destino ya recibió eventos, detén primero sus productores y guarda un respaldo de sus datos y colas antes de volver al origen. Registra desde qué momento hay datos nuevos en destino para poder reconciliarlos. Volver al origen no incorpora esos eventos automáticamente.
4. Para el siguiente respaldo reutiliza el procedimiento del paso 3 sobre el equipo activo. Registra fecha, revisión y archivos incluidos. Prueba periódicamente la restauración en un destino separado, con sus propios volúmenes y puertos, antes de confiar en la copia.

### Pausar cámaras, gestionar accesos y configurar correo

Después de actualizar el código, reconstruye el backend, el frontend y la imagen del worker. Prisma aplica la migración al arrancar el backend. Recrea cada contenedor de cámara con el comando registrado y su archivo de cola. Reiniciar un contenedor existente conserva la imagen anterior.

- En **Cámaras**, un administrador puede editar ubicación y fuente, **Pausar vigilancia** o **Reactivar vigilancia**. El worker consulta el estado cada cuatro segundos. Al pausar, termina el proceso de video e inferencia y conserva un supervisor ligero para poder reactivar la cámara. El historial, la calibración y la cola permanecen en disco. Al reactivar, se retoman los envíos pendientes.
- Comprueba con `docker stats` que el contenedor pausado baje de consumo y compara los FPS de las otras cámaras antes y después. Si cambias el enlace por una fuente con otro encuadre, revisa la calibración antes de usar sus mediciones.
- En **Accesos**, un administrador puede crear usuarios de consulta o administradores, cambiar contraseñas y desactivar cuentas. Cambiar una cuenta invalida sus sesiones previas. La cuenta inicial conserva permisos de administración.

Para recibir avisos de posibles infracciones de cámaras en vivo, configura en `.env` los valores SMTP del proveedor y la lista autorizada de destinatarios. Los avisos agrupan por evento los motivos detectados como exceso de velocidad estimada, cruce con fase roja y cambio de carril restringido. Incluyen cámara, fecha e identificador de evento para revisarlo en el panel.

| Variable | Valor |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | Servidor y puerto del proveedor. Normalmente 587 para STARTTLS o 465 para TLS directo. |
| `SMTP_SECURE` | `false` para STARTTLS obligatorio, `true` para TLS directo. |
| `SMTP_USER`, `SMTP_PASSWORD` | Credenciales SMTP del proveedor si requiere autenticación. |
| `ALERT_EMAIL_FROM` | Remitente autorizado por el proveedor. |
| `ALERT_EMAIL_TO` | Uno o varios destinatarios autorizados, separados por comas. |

Aplica el cambio con `docker compose up -d backend`. Para la primera comprobación usa un buzón de prueba autorizado y revisa los logs del backend si el aviso queda pendiente. PostgreSQL conserva los avisos pendientes para reintentar si falla el envío.

En **Alertas por correo**, una cuenta administradora también puede guardar esos valores desde el panel, habilitar los avisos y enviar una prueba a los destinatarios guardados. La configuración del panel prevalece sobre `.env` y se conserva en PostgreSQL. La contraseña SMTP se guarda cifrada con una clave derivada de `JWT_SECRET`. Si cambias ese secreto, vuelve a guardar la contraseña SMTP.

El historial admite fecha y hora inicial y final en UTC. Puedes usar solo uno de los límites. El filtro final incluye los eventos de todo el minuto seleccionado y se combina con los demás filtros.

Para servir el panel y la API desde una sola dirección, construye el frontend con `NEXT_PUBLIC_API_URL=/ docker compose up -d --build frontend`. Esa configuración permite abrir el panel tras un túnel HTTPS sin que el navegador del visitante intente llamar a su propio `localhost`.

# Worker de video en Hostinger con panel y PostgreSQL locales

**Fecha de consulta de precios** · 7 de diciembre de 2026  
**Moneda** · Dólares estadounidenses (USD)  
**Piloto** · `cam_usa_2`, Alligood Way, Lebanon, Tennessee

## Recomendación

Empieza por una **RTX 4090 de 24 GB** durante **cuatro horas**, con Ubuntu 24.04. Como punto de partida elige **4 vCPU, 8 GB de RAM y 50 GB de disco**, o el tamaño disponible más cercano que cubra esos recursos. Es una configuración para probar una cámara, no un mínimo garantizado del proveedor. La tarifa más baja publicada puede corresponder a un tamaño menor, así que confirma el consumo real de créditos en hPanel antes de desplegar.

Mueve solo el worker. El panel, el backend, PostgreSQL, las calibraciones y los eventos permanecen en el equipo local. La medición local de referencia para `cam_usa_2` fue **0,9 FPS anotados** en 10 segundos, a 1280 × 720, con YOLO a 416 px. El objetivo inicial de la prueba es acercarse a **8 FPS entregados al panel** y comprobar que el conteo y los eventos conservan su calidad. La GPU mejora la inferencia, mientras que la decodificación, el seguimiento, la codificación JPEG y la red también determinan el resultado.

## Planes GPU y costos

Tarifas públicas **desde** en la ficha comercial consultada. Los cálculos suponen la tarifa de la tabla sin impuestos, cambios por región, tamaño adicional ni descuentos por volumen. **176 horas** equivalen a 8 horas durante 22 días y **730 horas** representan un mes promedio continuo.

| GPU NVIDIA | VRAM | Créditos/h | Desde USD/h | Piloto 4 h | 176 h | 730 h |
|---|---:|---:|---:|---:|---:|---:|
| RTX 4090 | 24 GB | 42 | $0,42 | $1,68 | $73,92 | $306,60 |
| RTX 5090 | 32 GB | 64 | $0,64 | $2,56 | $112,64 | $467,20 |
| RTX PRO 6000 Server | 96 GB | 70 | $0,70 | $2,80 | $123,20 | $511,00 |
| L40S | 48 GB | 96 | $0,96 | $3,84 | $168,96 | $700,80 |
| A100 | 80 GB | 155 | $1,55 | $6,20 | $272,80 | $1.131,50 |
| H200 | 141 GB | 330 | $3,30 | $13,20 | $580,80 | $2.409,00 |
| B200 | 192 GB | 450 | $4,50 | $18,00 | $792,00 | $3.285,00 |
| B200 dedicada | 192 GB | 708 | $7,08 | $28,32 | $1.246,08 | $5.168,40 |

Algunos artículos de Hostinger muestran tarifas anteriores o de otro mercado, como **US$0,38/h** para la RTX 4090. Para presupuestar se usó la ficha comercial consultada. La cifra aplicable es la que indique hPanel para la GPU, región y tamaño exactos. [Tarifas GPU de Hostinger](https://www.hostinger.com/gpu-hosting) · [Opciones y tamaños de instancia](https://www.hostinger.com/support/how-to-choose-the-right-gpu-instance-at-hostinger/)

- **Consumo inicial frente a desembolso.** Cuatro horas a 42 créditos/h consumen 168 créditos. La guía del proveedor documenta recargas de 500 créditos por US$5, 2.200 por US$20 y 6.000 por US$50. Si la cuenta está vacía y el paquete de 500 sigue disponible, el desembolso inicial sería US$5 y quedarían 332 créditos. Confirma paquetes y precios en tu cuenta. [Guía de precios y recargas](https://www.hostinger.com/tutorials/cloud-gpu-pricing/)
- **Cobro durante toda la vida de la instancia.** Parar Docker o dejar la instancia ociosa sigue consumiendo créditos. La documentación de facturación indica que destruir la instancia es lo que detiene el cobro. En el escenario de 176 h al mes, las horas fuera del horario solo se ahorran destruyendo y recreando la instancia según corresponda. Si el saldo llega a cero, la instancia se elimina, con todo su almacenamiento local. [Facturación y persistencia](https://www.hostinger.com/support/how-to-manage-billing-and-credits-for-your-hostinger-gpu-instance/)
- **Tráfico.** La ficha comercial anuncia que el egreso no tiene cargo adicional. Revisa las condiciones de la instancia, el costo de tu conexión local y el almacenamiento externo si lo contratas. [Condiciones comerciales GPU](https://www.hostinger.com/gpu-hosting)

### VPS KVM opcional para alojar el panel en el futuro

Este despliegue mantiene el panel y la base de datos en tu equipo, así que **no requiere contratar un VPS KVM**. Si luego quieres alojarlos en Hostinger, puedes añadir un VPS CPU con almacenamiento persistente y dejar la GPU para el worker.

| Plan KVM | vCPU | RAM | NVMe | Tráfico | Promoción mensual equivalente | Pago adelantado 24 meses | Renovación mensual equivalente |
|---|---:|---:|---:|---:|---:|---:|---:|
| KVM 1 | 1 | 4 GB | 50 GB | 4 TB | $6,49 | $155,76 | $11,99 |
| KVM 2 | 2 | 8 GB | 100 GB | 8 TB | $8,79 | $210,96 | $14,99 |
| KVM 4 | 4 | 16 GB | 200 GB | 16 TB | $12,99 | $311,76 | $28,99 |
| KVM 8 | 8 | 32 GB | 400 GB | 32 TB | $25,99 | $623,76 | $49,99 |

Las promociones y la renovación corresponden a la oferta estadounidense consultada. Los VPS usan CPU y están sujetos al sistema de créditos de CPU del proveedor. [Precios VPS](https://www.hostinger.com/vps-hosting) · [Créditos de CPU](https://www.hostinger.com/support/how-cpu-credits-work-on-hostinger-vps/)

## Arquitectura y ancho de banda

```text
Cámara / HLS ──► Worker Python + YOLO/CUDA en Hostinger
                           │
         Configuración, JPEG anotados, fotogramas limpios y eventos
                           │ SSH inverso iniciado desde el equipo local
                           ▼
              NestJS local :3001 ──► PostgreSQL local
                           │
                       MJPEG / API
                           ▼
              Next.js local http://localhost:3000
```

El worker inicia las peticiones HTTP. El navegador mantiene `NEXT_PUBLIC_API_URL=http://localhost:3001`. El remoto usa `API_URL=http://127.0.0.1:13001/api/v1`, donde el puerto remoto de loopback se reenvía al backend local. PostgreSQL permanece en la red de Docker.

| Función | Ruta del proyecto |
|---|---|
| Cargar el enlace y la calibración guardada | `GET /api/v1/worker/cameras/cam_usa_2` |
| Publicar video anotado y referencias | `POST /api/v1/telemetry/frames/cam_usa_2` |
| Guardar eventos del worker | `POST /api/v1/telemetry/events/batch` |
| Ver MJPEG, fotograma y señales en el panel | `GET /api/v1/stream/cam_usa_2` y sus subrutas `snapshot` y `signals` |
| Leer evidencias copiadas al backend local | `GET /api/v1/evidences/:date/:intersection/:file` |

Con un JPEG medio de **110 kB** a **8 FPS**, el retorno ocupa aproximadamente **7,04 Mb/s por cámara** y **21,12 Mb/s para tres**. El fotograma de referencia cada tres segundos añadiría unos **0,29 Mb/s por cámara** al mismo tamaño. Son estimaciones de tráfico bruto, antes de sobrecarga SSH/HTTP. A 730 horas, son unos **2,31 TB por cámara** solo para JPEG anotados. Mide el tamaño real y reserva margen en la descarga local. El video original lo descarga el servidor remoto directamente del proveedor de la cámara.

## Despliegue

### 1. Preparar el equipo local

Ejecuta desde la raíz del repositorio.

```bash
docker compose up -d db backend frontend
docker compose ps
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/v1/cameras
```

Sin credenciales, el último comando debe devolver **401**. Si solo se usa en esta máquina, limita en `docker-compose.yml` las publicaciones de backend y frontend a `127.0.0.1:3001:3001` y `127.0.0.1:3000:3000` y reaplica esos servicios. Si accedes desde otra máquina de tu LAN, conserva el acceso LAN necesario y limita el acceso público desde el router y firewall.

Inicia sesión en el panel y confirma que `cam_usa_2` tiene su enlace correcto y sus líneas o carriles guardados. Guarda una copia de PostgreSQL en un directorio local protegido.

```bash
umask 077
mkdir -p "$HOME/cctv-backups"
docker compose exec -T db pg_dump -U traffic -d traffic -Fc \
  > "$HOME/cctv-backups/traffic-antes-hostinger.dump"
```

### 2. Crear y preparar la instancia GPU

1. En hPanel abre **GPU & LLM**, selecciona GPU, región y tamaño. Elige **Ubuntu 24.04** y agrega tu clave pública SSH. Confirma tarifa y saldo. [Alta de instancia GPU](https://www.hostinger.com/support/how-to-set-up-a-gpu-instance-at-hostinger/)
2. Usa los datos exactos de **Manage → SSH**. Puedes definir el alias `cctv-gpu` en `~/.ssh/config` local. Verifica la huella del servidor antes de aceptar una conexión nueva.

```sshconfig
Host cctv-gpu
    HostName IP_O_HOST_DE_HPANEL
    User USUARIO_DE_HPANEL
    Port PUERTO_DE_HPANEL
    IdentityFile ~/.ssh/id_ed25519
    IdentitiesOnly yes
```

3. En la instancia ejecuta `nvidia-smi`. Instala Docker Engine para Ubuntu y NVIDIA Container Toolkit si la plantilla no los trae. Ejecuta los comandos con una cuenta autorizada para usar Docker. El runtime debe permitir contenedores GPU y red de host para los comandos de este piloto. [Docker Engine para Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)

```bash
nvidia-smi
docker version
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker run --rm --gpus all ubuntu:24.04 nvidia-smi
```

Omite la configuración y el reinicio de Docker si ya funciona `docker run --gpus all …`. Si el host reconoce la GPU pero el contenedor no, resuelve primero el runtime. Si Docker no está disponible en la plantilla, la alternativa es ejecutar Python 3.11 o compatible en un entorno virtual de la instancia e instalar PyTorch con CUDA, las dependencias de `worker/requirements.txt` y `lap>=0.5.12`. En ese caso, ejecuta desde `~/cctv/worker`, conserva las mismas variables y adapta `/data` y `/evidences` a rutas absolutas del host. [Instalación y verificación de PyTorch](https://docs.pytorch.org/get-started/locally/)

### 3. Copiar solo el código y el modelo del worker

Desde el repositorio **local**.

```bash
ssh cctv-gpu 'mkdir -p ~/cctv/data ~/cctv/evidences'
tar -czf - worker/Dockerfile worker/requirements.txt worker/traffic_worker \
  | ssh cctv-gpu 'tar -xzf - -C ~/cctv'
scp worker/data/yolo11n.pt cctv-gpu:~/cctv/data/yolo11n.pt
```

Si el modelo no existe en esa ruta, copia el mismo archivo `.pt` que usa el worker local desde su ubicación real. Copia por separado el modelo de matrículas si está habilitado. Evita llevar el `.env` completo, claves SSH, volúmenes de base de datos o credenciales del panel.

En **Hostinger** construye la imagen y comprueba que CUDA puede ejecutar una operación dentro del contenedor.

```bash
cd "$HOME/cctv"
docker build -t cctv-worker:hostinger ./worker
docker run --rm --gpus all cctv-worker:hostinger python -c \
  'import torch; assert torch.cuda.is_available(); print(torch.__version__, torch.version.cuda, torch.cuda.get_device_name(0)); print(torch.ones(1, device="cuda").item())'
```

Si PyTorch informa CUDA no disponible o falla la operación, revisa la versión del driver y la compilación de PyTorch instalada en la imagen. Para una GPU nueva, selecciona una versión de PyTorch con soporte CUDA para esa arquitectura y verifica de nuevo antes de dejar el servicio cobrándose. [Verificación CUDA de PyTorch](https://docs.pytorch.org/get-started/locally/)

### 4. Abrir el túnel privado

Desde **tu equipo local**, en una terminal que debes mantener abierta.

```bash
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 \
  -o ServerAliveCountMax=3 \
  -R 127.0.0.1:13001:127.0.0.1:3001 cctv-gpu
```

En **otra sesión SSH** verifica que el puerto remoto escuche solo en `127.0.0.1` y que el backend responda.

```bash
ss -ltn 'sport = :13001'
curl -sS --max-time 5 -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:13001/api/v1/cameras
```

Espera **401**, como en local. Si falla el reenvío, comprueba que el servidor SSH permita el reenvío remoto y que el puerto no esté en uso. Si `ss` muestra `0.0.0.0` o `[::]`, cierra el túnel y revisa `GatewayPorts` antes de continuar. El puerto remoto debe quedar en loopback. Para 24/7, supervisa el túnel desde el equipo local con `systemd` o `autossh` y mantenlo encendido. Si se usa una VPN privada, sustituye la URL por la dirección privada alcanzable del backend y omite este túnel.

### 5. Configurar y arrancar el worker remoto

En **Hostinger**, crea `~/cctv/worker.env` con permisos `600`. Copia únicamente `WORKER_ID` y `WORKER_TOKEN` del backend local por un canal privado. Usa el mismo `INTERSECTION_ID` del worker local que vas a sustituir.

```dotenv
API_URL=http://127.0.0.1:13001/api/v1
WORKER_ID=REEMPLAZAR_CON_WORKER_ID_LOCAL
WORKER_TOKEN=REEMPLAZAR_CON_WORKER_TOKEN_LOCAL
INTERSECTION_ID=int-01
CAMERA_ID=cam_usa_2
EVIDENCE_DIR=/evidences
```

En el servidor llega solo el identificador y token del worker. La API autentica esa pareja y actualmente la comparte entre workers. Para entornos con varios operadores o servidores, conviene separar las credenciales por worker o cámara antes de ampliar el acceso.

Verifica la configuración autenticada sin imprimir la URL de la cámara ni el token.

```bash
cd "$HOME/cctv"
chmod 600 worker.env
docker run --rm -i --network host --env-file worker.env cctv-worker:hostinger python - <<'PY'
import os
import httpx

camera = os.environ["CAMERA_ID"]
headers = {"X-Worker-Id": os.environ["WORKER_ID"], "X-Worker-Token": os.environ["WORKER_TOKEN"]}
response = httpx.get(f'{os.environ["API_URL"]}/worker/cameras/{camera}', headers=headers, timeout=10)
response.raise_for_status()
calibration = response.json()["calibration"]
assert calibration, f"{camera} no tiene calibración"
print(f"{camera}: acceso y calibración correctos")
PY
```

Cuando el piloto esté listo, detén **solo** el worker local de Alligood Way. El nombre usado en esta instalación es `cctv-worker-alligood`. Conserva el archivo de cola local `worker/data/cam_usa_2.db`. Mantener dos productores con el mismo `CAMERA_ID` mezcla sus fotogramas y puede producir eventos duplicados.

```bash
# Equipo local
docker stop -t 20 cctv-worker-alligood
```

```bash
# Hostinger
cd "$HOME/cctv"
docker run -d --name cctv-worker-alligood-gpu --restart unless-stopped \
  --gpus all --network host --env-file worker.env \
  -v "$PWD/data:/data" -v "$PWD/evidences:/evidences" \
  cctv-worker:hostinger python -m traffic_worker \
  --model /data/yolo11n.pt --outbox /data/cam_usa_2.db \
  --inference-size 416 --inference-threads 2 --stream-fps 8 --stream-quality 75

docker logs --tail 30 cctv-worker-alligood-gpu
nvidia-smi
```

El worker toma la fuente y calibración de PostgreSQL por el túnel. Comprueba uso de GPU **durante la detección**, además del ensayo de CUDA. Tras comparar contra la referencia local a 416 px, prueba 640 px con el mismo encuadre si necesitas más detalle para peatones o vehículos distantes. Cambiar el tamaño de inferencia no cambia las coordenadas de la calibración. Cambiar la resolución o el encuadre de la **fuente** sí puede requerir recalibrar.

### 6. Consumir el resultado en local

Abre **http://localhost:3000**, selecciona **cam_usa_2**, elige **Stream anotado** y pulsa **Reconectar**. Deben aparecer las mismas líneas y carriles guardados, junto con detecciones nuevas. Revisa **Historial** para ver si continúan entrando eventos. La referencia de YouTube sirve para comprobar la fuente y no mide la velocidad del pipeline anotado.

**Criterio del piloto.** Mide el número de cuadros MJPEG entregados durante al menos 30 segundos, repite tres veces y anota el valor junto al FPS del HUD. Valida también el retraso de la imagen, la continuidad tras una desconexión breve del túnel, la llegada de eventos y varios cruces observados manualmente. Usa el mismo encuadre y las mismas opciones de carga para comparar. **8 FPS** es el límite inicial. Para comprobar un mínimo sostenido de 8 FPS, eleva el límite a 10 y vuelve a medir. La tasa real depende de toda la cadena de procesamiento.

## Evidencias y persistencia

El proyecto actual guarda fotos y montajes en disco y envía a PostgreSQL **la ruta**, no los bytes del JPEG. Un worker remoto puede guardar un evento cuyo archivo todavía no exista en el volumen local. Para el piloto copia las evidencias de Hostinger al volumen del backend periódicamente.

```bash
# Equipo local, desde el repositorio. rsync o equivalente debe estar disponible en ambos extremos.
umask 077
evidence_stage="$HOME/cctv-backups/evidencias-hostinger"
mkdir -p "$evidence_stage"
rsync -a cctv-gpu:~/cctv/evidences/ "$evidence_stage/"
docker compose cp "$evidence_stage/." backend:/evidences/
```

Las rutas mantienen el formato `fecha/intersección/archivo.jpg`. No uses `rsync --delete` sobre el conjunto de evidencias locales. Para producción, automatiza la copia con supervisión o implementa una subida autenticada a almacenamiento persistente y conserva los controles de acceso y retención. Un túnel caído conserva en la cola SQLite los eventos ya creados, pero las imágenes en vivo no se reproducen retroactivamente.

## Reversión y cierre de costos

1. Mientras el túnel siga disponible, deja que la cola del worker remoto se vacíe. Confirma que el panel recibe eventos y que la cola marca cero. El worker puede terminar sin poder entregar todos los eventos, por lo que conviene respaldar la cola además de las evidencias.
2. Detén el contenedor remoto. Con el worker detenido, respalda `~/cctv/data/cam_usa_2.db` mediante una copia consistente de SQLite y conserva aparte sus archivos auxiliares si existen. Descarga esa copia y las evidencias antes de destruir la instancia. Si quedan eventos, un worker puede reintentar con esa cola y los mismos datos de autenticación. Conserva su nombre aparte del archivo que ya usa el worker local.
3. Reinicia únicamente el worker local de esa cámara y verifica imagen e historial.

```bash
# Equipo local. Si el contenedor anterior se ejecutaba con --rm, créalo de nuevo.
docker compose --profile worker run -d --rm --no-deps \
  --name cctv-worker-alligood -e CAMERA_ID=cam_usa_2 worker \
  python -m traffic_worker --model /data/yolo11n.pt \
  --outbox /data/cam_usa_2.db --stream-fps 8
```

Si el contenedor anterior sigue existiendo, recupéralo con `docker start cctv-worker-alligood` en lugar de crear otro con el mismo nombre. Solo después de confirmar los respaldos, destruye manualmente la instancia desde hPanel si deseas detener el cobro. No se ha contratado ni desplegado una GPU remota para elaborar esta guía.

### Recuperar la cola si quedaron eventos pendientes

Con el worker remoto detenido, crea una copia consistente en **Hostinger**. SQLite copiará el estado confirmado al archivo de respaldo.

```bash
cd "$HOME/cctv"
umask 077
python3 - <<'PY'
import sqlite3

with sqlite3.connect("file:data/cam_usa_2.db?mode=ro", uri=True) as source:
    with sqlite3.connect("cam_usa_2-recuperacion.db") as backup:
        source.backup(backup)
        print("Eventos pendientes:", backup.execute("SELECT count(*) FROM outbox").fetchone()[0])
PY
```

En **local**, descarga el archivo con un nombre distinto al de la cola activa. El comando siguiente reintenta solo los registros existentes con el backend local. No inicia la cámara. Si quedan pendientes, conserva la copia y revisa los errores antes de destruir la instancia.

```bash
scp cctv-gpu:~/cctv/cam_usa_2-recuperacion.db worker/data/cam_usa_2-recuperacion.db
docker compose --profile worker run --rm --no-deps -T worker python - <<'PY'
import asyncio
import os

import httpx
from traffic_worker.__main__ import Outbox

async def main():
    path = "/data/cam_usa_2-recuperacion.db"
    if not os.path.isfile(path):
        raise SystemExit("Falta la copia de la cola remota")
    outbox = Outbox(path)
    headers = {"X-Worker-Id": os.environ["WORKER_ID"], "X-Worker-Token": os.environ["WORKER_TOKEN"]}
    async with httpx.AsyncClient(timeout=10) as client:
        await outbox.flush(client, os.environ["API_URL"].rstrip("/"), headers)
    remaining = outbox.pending_count()
    print("Eventos pendientes:", remaining)
    if remaining:
        raise SystemExit(1)

asyncio.run(main())
PY
```

## Diagnóstico rápido

| Síntoma | Qué comprobar |
|---|---|
| `Connection refused` en el puerto 13001 | Túnel activo, permiso de reenvío SSH, backend escuchando en 3001 y `--network host` en el contenedor remoto |
| `401` autenticado en configuración o telemetría | `WORKER_ID` y `WORKER_TOKEN` idénticos a los del backend local |
| `404` en configuración | Código de cámara correcto. Una calibración vacía puede llevar al modo vista previa |
| CUDA no disponible | `nvidia-smi` en host y contenedor, opción `--gpus all`, versión de PyTorch compatible con CUDA |
| Imagen entrecortada con GPU poco utilizada | Lectura HLS, latencia del túnel, CPU de decodificación, JPEG y ancho de banda local |
| Entrada visible en historial con foto ausente | Copiar el JPEG remoto a la misma ruta en el volumen local de evidencias |
| El panel queda congelado al apagar el PC | Mantener encendidos backend y túnel locales, o moverlos posteriormente a un equipo siempre disponible |

Referencias del proyecto. [README](README.md) · [Docker Compose](docker-compose.yml) · [Contenedor del worker](worker/Dockerfile) · [Worker](worker/traffic_worker/__main__.py) · [API](backend/src/module.ts)

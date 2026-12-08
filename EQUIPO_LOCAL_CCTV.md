# Especificaciones y presupuesto para operar el monitor CCTV en local

**Referencia de mercado** · EE. UU., dólares estadounidenses, 7 de diciembre de 2026  
**Carga inicial** · Tres cámaras a 1280 × 720, YOLO11n y ByteTrack, cruces, carriles y lectura de semáforos según calibración.

## Qué equipo conviene comprar

Si Hostinger se encarga de la inferencia, **primero reutiliza el equipo actual** para el panel, el backend y PostgreSQL. En una medición durante la operación local, el backend consumió alrededor de **0,6 % de CPU** mientras cada uno de los tres workers usaba cerca de un núcleo. El video anotado de Alligood Way llegó a **0,9 FPS** tras reducir la entrada de YOLO a 416 px. El gasto principal, si todo se procesa en casa, debe dirigirse a la **GPU NVIDIA y a una CPU capaz de decodificar y publicar los tres streams**.

| Escenario | Configuración orientativa | Inversión inicial estimada |
|---|---|---:|
| Panel local y worker en Hostinger | Reutilizar el PC actual con SSD o usar un mini PC x86-64 con 16 GB de RAM, SSD de 512 GB y Ethernet Gigabit | $0 si se reutiliza; $300–550 por un mini PC de referencia, más el costo de la nube |
| Todo local para las tres cámaras | Ryzen 7 9700X, RTX 5060 Ti **16 GB**, 32 GB DDR5, SSD NVMe de 2 TB, Ethernet y UPS | **$2.185–2.840** con UPS |
| Todo local con más margen de inferencia | Ryzen 7 9700X, RTX 5070 Ti **16 GB**, 32 GB DDR5, SSD NVMe de 2 TB, fuente de 850 W y UPS dimensionado al consumo | **$2.860–3.515** con UPS |

Los rangos son presupuestos, no cotizaciones. No incluyen impuestos, envío, monitor, cámaras, mano de obra ni discos para grabación continua. Para comparar mini PC, se consultaron un OptiPlex Micro reacondicionado de 16 GB/512 GB y una referencia nueva de 16 GB/512 GB cercana a $500. [OptiPlex de referencia](https://www.bestbuy.com/product/dell-optiplex-5080-micro-i5-10500t-16gb-512gb-ssd-windows-11-pro-black/J39WY9TJZQ) · [Referencia de mini PC nuevo](https://www.techradar.com/live/news/cyber-monday-mini-pc-deals-2026-live)

No hay una configuración con FPS perfectos garantizados. El resultado depende de la fuente, la resolución, el tamaño de los objetos, la concurrencia, los modelos y la red. Compra con una política de devolución clara y usa los criterios de aceptación de esta guía antes de adoptar el equipo para uso continuo.

## Lista de piezas para la torre local

| Componente | Especificación de partida | Presupuesto USD |
|---|---|---:|
| CPU | AMD Ryzen 7 9700X, 8 núcleos y 16 hilos, AM5 | $240–290 |
| Placa | B650 o B850 AM5 con BIOS compatible con Ryzen 9000, ranura principal PCIe x16 física, dos M.2 y Ethernet Gigabit o 2,5 GbE | $140–200 |
| RAM | 32 GB DDR5 en kit 2 × 16 GB, compatible con la placa. Para estabilidad, valida primero a velocidad estándar | $400–500 |
| SSD | NVMe PCIe 4.0 de 2 TB para sistema, Docker, PostgreSQL, colas, evidencias y espacio de trabajo | $280–400 |
| GPU | NVIDIA GeForce RTX 5060 Ti **16 GB** | $800–900 |
| Fuente | 750 W de buena calidad, 80 Plus Gold, preferentemente ATX 3.1 y con el conector requerido por la GPU exacta | $95–150 |
| Gabinete | Torre con ventilación frontal, espacio para la GPU y dos o más ventiladores | $65–115 |
| Disipador | Disipador de aire compatible con AM5, dimensionado para uso continuo | $35–65 |
| UPS | Aproximadamente 1.000 VA para la configuración inicial si su capacidad en W y autonomía cubren el equipo y el router | $130–220 |
| **Total** | **Con UPS** | **$2.185–2.840** |

El Ryzen 7 9700X tiene un TDP nominal de 65 W. La RTX 5060 Ti tiene una potencia gráfica de referencia de 180 W y la RTX 5070 Ti, de 300 W. Son datos de componentes, no el consumo del equipo completo. Confirma longitud, ranuras, cableado y recomendaciones de la tarjeta exacta. Para la variante superior, se presupuestaron **$1.450–1.550** para la RTX 5070 Ti y **$120–175** para una fuente de 850 W. Si necesitas más autonomía o capacidad de UPS, cotízalo aparte. [AMD Ryzen 7 9700X](https://www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-7-9700X.html) · [Comparador NVIDIA](https://www.nvidia.com/en-us/geforce/graphics-cards/compare/) · [UPS de referencia de 1.000 VA y 600 W](https://www.bestbuy.com/product/cyberpower-1000va-brg1000avrlcd-ups-with-600w-avr-lcd-and-2-1-usb-charging-black/JX8P929R8S/sku/12561193)

Los precios de GPU y memoria se basan en ventas observadas, no en precios de lanzamiento. Se encontraron referencias de **US$799,99** para la RTX 5060 Ti 16 GB, **US$1.479,99** para una RTX 5070 Ti y **US$449,99–479,99** para kits DDR5 de 32 GB. Una referencia para el Ryzen 7 fue **US$257,02** y para un SSD NVMe de 2 TB, **US$281,51**. Compara también el costo de un combo CPU + placa + RAM. El resto de la tabla son asignaciones estimadas de presupuesto. [GPU minorista](https://www.bestbuy.com/site/searchpage.jsp?cp=2&id=pcat17071&st=ti) · [DDR5 en Best Buy](https://www.techradar.com/pro/even-the-god-of-thunder-cant-hammer-down-ram-prices-but-best-buy-has-smashed-usd80-off-32gb-of-lexars-thor-ddr5-memory) · [DDR5 en Newegg](https://www.techradar.com/pro/corsair-vengeance-32gb-ddr5-6000-ram-deal-save-usd110-at-newegg-as-memory-prices-are-set-to-stay-high-into-2028) · [Mercado de CPU](https://plumzoo.com/prices/cpus) · [Mercado de SSD](https://www.basketprice.com/ssd) · [Ejemplo de combo AM5](https://www.microcenter.com/product/5007703/amd-ryzen-7-9700x%2C-gigabyte-b650-aorus-elite-ax-ice-am5%2C-gskill-flare-x5-series-32gb-ddr5-6000-kit%2C-computer-build-bundle)

### Compatibilidad y capacidad

- **32 GB de RAM** es el punto de partida del servidor de tres cámaras. Evalúa 64 GB si vas a sumar más workers, ejecutar modelos adicionales u operar otros servicios pesados en el mismo equipo.
- **16 GB de VRAM** deja margen para varias instancias de YOLO. Mide memoria, utilización y FPS con todas las cámaras activas. El modelo de matrículas y OCR suman carga y deben entrar en la prueba si se van a usar.
- **Ethernet por cable.** Gigabit alcanza para la carga inicial. Con cámaras IP, usa un switch PoE si sus modelos lo requieren y dimensiona su presupuesto de potencia. Para cámaras públicas, la calidad de Internet y de la fuente HLS sigue influyendo aunque el equipo tenga GPU.
- **UPS y refrigeración.** Mide potencia en la toma con la carga real, suma el consumo del router y deja margen en W. Configura apagado ordenado y comprueba autonomía real. En uso 24/7, configura arranque tras cortes en BIOS si el equipo lo permite.
- **Reutilización.** Una torre existente con espacio, fuente y conector compatibles puede recibir solo la GPU. Un mini PC típico es una buena opción para el panel, pero no se debe presupuestar como torre ampliable con una tarjeta de escritorio.

## Configuración de software y arranque local

Usa **Ubuntu 24.04 LTS x86-64**, Docker Engine y Docker Compose. Instala un driver NVIDIA compatible con la GPU y el NVIDIA Container Toolkit. Verifica primero `nvidia-smi` en el host y después el acceso a CUDA dentro de la **imagen del proyecto**. [Docker en Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [Acceso GPU con Compose](https://docs.docker.com/compose/how-tos/gpu-support/) · [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)

### 1. Crear una configuración local complementaria

Guarda este archivo como `docker-compose.gpu.yml` junto al Compose actual. Es un ejemplo para el nuevo equipo. El perfil `worker` permanece en el archivo base.

```yaml
services:
  worker:
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
```

Desde el repositorio, con las variables locales ya configuradas.

```bash
docker compose up -d db backend frontend
docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile worker config --quiet
docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile worker build worker

nvidia-smi
docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile worker \
  run --rm --no-deps worker python -c \
  'import torch; assert torch.cuda.is_available(); print(torch.version.cuda, torch.cuda.get_device_name(0)); print(torch.ones(1, device="cuda").item())'
```

Si CUDA está visible pero la operación falla, comprueba la compatibilidad entre driver, arquitectura de GPU y versión de PyTorch instalada. Docker y PyTorch deben superar esta prueba antes de medir el stream. [Verificación de PyTorch](https://docs.pytorch.org/get-started/locally/)

### 2. Arrancar una cámara y luego las demás

Reusa en PostgreSQL los códigos y calibraciones guardados. Usa la misma fuente y el mismo encuadre que se emplearon para calibrar. Antes de iniciar un nuevo worker, detén el productor anterior que publique el mismo código. Mantén un archivo SQLite distinto por cámara.

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile worker \
  run -d --no-deps --name cctv-local-gpu-alligood -e CAMERA_ID=cam_usa_2 worker \
  python -m traffic_worker --model /data/yolo11n.pt --outbox /data/cam_usa_2.db \
  --inference-size 416 --inference-threads 2 --stream-fps 10 --stream-quality 75

docker logs --tail 30 cctv-local-gpu-alligood
nvidia-smi
```

El archivo `worker/data/yolo11n.pt` debe existir si usas ese argumento. Repite para `cam_usa` y `cam-01` con nombres únicos, sus valores de `CAMERA_ID` y sus archivos de cola existentes. En la instalación actual se usan `cam_usa.db` y `outbox.db`, respectivamente. El panel está en **http://localhost:3000**. Comprueba actividad de GPU durante la detección. Para uso continuo define un servicio supervisado por cámara con su política de reinicio, conserva la cola en disco y supervisa que sigan llegando fotogramas. Si todos los workers comparten GPU, aumenta la carga uno por uno.

## Red, almacenamiento y operación

| Concepto | Dimensionamiento inicial |
|---|---|
| Entrada de video | Si cada fuente consume 4 Mb/s, tres fuentes suman 12 Mb/s. Mide la tasa real de HLS o RTSP. |
| MJPEG anotado | A 8 FPS y 110 kB por JPEG, unos 7,04 Mb/s por cámara o 21,12 Mb/s para tres, antes de sobrecarga y espectadores adicionales. En todo local circula por el equipo o LAN según dónde se abra el panel. |
| Hostinger con panel local | Reserva margen de descarga para el retorno. A tres cámaras con esas hipótesis, usar 50 Mb/s efectivos como punto de partida y medir bajo carga. |
| SSD operativo | Mantén margen libre y supervisa PostgreSQL, la carpeta de evidencias y las colas SQLite. Usa copias fuera de la torre. |
| Grabación continua opcional | El sistema actual guarda eventos y evidencia, y distribuye video en vivo. Un grabador separado a 4 Mb/s por cámara usaría unos 43,2 GB/día por cámara. Para tres cámaras durante 14 días son unos 1,81 TB antes de margen, redundancia y copias. Presupuesta un disco separado si necesitas ese historial. |

Calcula la retención de evidencias reales como `archivos por día × tamaño medio × días de retención`. Un respaldo de PostgreSQL por sí solo guarda rutas y metadatos. Incluye el volumen de evidencias y conserva los archivos de cola que contengan envíos pendientes. Verifica una restauración. Si vas a operar sin atención, revisa temperatura, disco libre, FPS por cámara, retraso del stream y antigüedad o tamaño de la cola.

## Costos de electricidad y comparación

Estos consumos son hipótesis en la toma eléctrica para presupuestar, no mediciones del equipo propuesto. Se usan **730 h/mes** y una tarifa de ejemplo de **US$0,18/kWh**.

| Configuración | Potencia media asumida | Consumo 24/7 | Costo al mes |
|---|---:|---:|---:|
| Mini PC para panel y base de datos | 25–60 W | 18,25–43,8 kWh | $3,29–7,88 |
| Torre con RTX 5060 Ti | 150–300 W | 109,5–219 kWh | $19,71–39,42 |
| Torre con RTX 5070 Ti | 220–380 W | 160,6–277,4 kWh | $28,91–49,93 |

Fórmula. `Costo = (W medios / 1000) × horas encendido × tarifa por kWh`. Mide el equipo terminado durante un día representativo. Si permanece encendido sin procesar, suma también esas horas con su consumo en reposo.

A la tarifa base GPU consultada, Hostinger RTX 4090 parte de **US$306,60/mes** si la instancia existe 730 horas. El presupuesto de compra de la torre de US$2.185–2.840 equivaldría aproximadamente a **8–11 meses** de diferencia entre GPU remota continua y electricidad local, si ambas soluciones alcanzaran el mismo rendimiento. Para **176 h/mes**, a US$73,92/mes de GPU y sin cobrar las horas fuera de uso, la diferencia daría del orden de **32–44 meses** si la torre procesa solo ese horario. Es una comparación simple sin impuestos, almacenamiento, respaldo, recargas, mantenimiento, internet, consumo del panel local en el escenario remoto ni valor residual. [Precios y despliegue del worker en Hostinger](DESPLIEGUE_WORKER_HOSTINGER.md)

## Pruebas de aceptación antes de declarar el equipo listo

1. **Establece la referencia.** Usa los mismos tres streams a 1280 × 720, la misma calibración por cámara y el mismo peso YOLO. Arranca a 416 px y repite a 640 px si los objetos pequeños requieren más detalle.
2. **Mide rendimiento de extremo a extremo.** Como objetivo inicial exige **al menos 8 FPS anotados sostenidos por cámara** con las tres activas. Realiza tres mediciones de 30 segundos y una prueba continua de al menos una hora. Evalúa por separado el retraso respecto de la fuente, que puede incluir el búfer propio de YouTube.
3. **Comprueba los eventos.** Revisa grabaciones o cruces observados manualmente, con buenas y malas condiciones de luz. Compara conteo vehicular, peatones, carriles, fases y evidencia. Verifica los km/h solo con un tramo y una referencia medidos. Los cruces dudosos se revisan en el historial.
4. **Prueba recuperación.** Interrumpe temporalmente una fuente o la conexión API, comprueba que la cola se conserva y que los eventos se reconcilian sin duplicados al volver. Prueba también reinicio del sistema y recuperación del backend.
5. **Revisa el margen.** Si la GPU está poco utilizada y los FPS siguen bajos, revisa decodificación y JPEG en CPU, procesamiento por cámara, tráfico y latencia de la fuente. Si la GPU se satura, ajusta tamaño de entrada, modelos y cantidad de cámaras antes de comprar más hardware.

Para comparar ambos caminos, haría primero el piloto remoto de una cámara y mediría el resultado. Si la operación va a ser diaria y permanente, monta la torre local a partir de ese objetivo medido. Si el uso es ocasional o todavía estás ajustando qué cámaras monitorear, el piloto por horas te permite confirmar la carga antes de comprometer el presupuesto de compra.

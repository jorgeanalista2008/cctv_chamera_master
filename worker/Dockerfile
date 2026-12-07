FROM python:3.11-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libxcb1 libxext6 libxrender1 libsm6 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "lap>=0.5.12"
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
COPY traffic_worker ./traffic_worker
ENTRYPOINT []

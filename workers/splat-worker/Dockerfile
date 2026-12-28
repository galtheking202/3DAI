# GPU image for COLMAP + gsplat. Build on a machine with NVIDIA Container Toolkit.
#   docker build -t 3dai-splat-worker workers/splat-worker
#   docker run --gpus all -p 8080:8080 -e SPLAT_WORKER_SECRET=... 3dai-splat-worker

FROM nvidia/cuda:12.4.1-devel-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    GSPLAT_TRAINER=/opt/gsplat/examples/simple_trainer.py \
    SPLAT_WORK_DIR=/data

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-pip python3-dev git ffmpeg wget unzip \
        colmap \
        build-essential \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt
RUN git clone --depth 1 https://github.com/nerfstudio-project/gsplat.git /opt/gsplat \
    && pip3 install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cu124 \
    && pip3 install --no-cache-dir /opt/gsplat \
    && pip3 install --no-cache-dir -r /opt/gsplat/examples/requirements.txt || true

WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip3 install --no-cache-dir -r /app/requirements.txt

# Optional: Niantic SPZ / PlayCanvas splat-transform for PLY -> SPZ.
RUN pip3 install --no-cache-dir spz || true

RUN pip3 install --no-cache-dir transformers torchvision timm einops kornia huggingface_hub || true

COPY pipeline.py app.py masking.py colmap_io.py cleanup.py finetune.py /app/

EXPOSE 8080
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]

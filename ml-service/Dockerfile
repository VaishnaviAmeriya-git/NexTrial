# Stage 1: Install pinned production-only ML dependencies into an isolated venv
FROM python:3.12-slim AS builder

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements-prod.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements-prod.txt

# Stage 2: Minimal non-root ML inference runtime
FROM python:3.12-slim

WORKDIR /app

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MALLOC_ARENA_MAX=2

RUN addgroup --system mlgroup && adduser --system --ingroup mlgroup mluser

COPY --from=builder /opt/venv /opt/venv
COPY --chown=mluser:mlgroup src ./src
COPY --chown=mluser:mlgroup app ./app
COPY --chown=mluser:mlgroup config ./config
COPY --chown=mluser:mlgroup artifacts ./artifacts

USER mluser

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=15s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health').read()"

CMD ["uvicorn", "src.api:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]

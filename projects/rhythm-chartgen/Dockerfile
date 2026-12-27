# -----------------------------------------------
# core stage
# -----------------------------------------------
FROM python:3.15.3-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS core

COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /bin/

WORKDIR /app

COPY .python-version pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-install-project

COPY src ./src
COPY scripts ./scripts
COPY tests ./tests
COPY lab ./lab
RUN uv sync --frozen && \
  uv run ruff format --check . && \
  uv run ruff check . && \
  uv run ty check . && \
  uv run pytest -n auto

RUN uv run chartgen demo -o demo.wav && \
  uv run chartgen build demo.wav -o songs/Demo

# -----------------------------------------------
# python production dependencies stage
# -----------------------------------------------
FROM python:3.15.3-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS python-production

COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /bin/

WORKDIR /app

COPY .python-version pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

# -----------------------------------------------
# melody analysis
# -----------------------------------------------
FROM python-production AS melody
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_PROJECT_ENVIRONMENT=/opt/melody
COPY lab/extract.py ./lab/
RUN uv sync --frozen --python 3.14 --no-dev --group lab --no-editable && \
    /opt/melody/bin/python -c 'from lab.extract import model; model()'

# -----------------------------------------------
# test stage
# -----------------------------------------------
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS test

ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH}

WORKDIR /app/simulator

COPY simulator/package.json simulator/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

COPY simulator ./
# 手書きの JSON で確かめると、chartgen の出力だけが変わったときに食い違いを見逃す
COPY --from=core /app/songs /app/songs
RUN SONGS_DIR=/app/songs bun run ci

# -----------------------------------------------
# production dependencies stage
# -----------------------------------------------
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS production-dependencies

WORKDIR /app/simulator

COPY simulator/package.json simulator/bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

# -----------------------------------------------
# final stage
# -----------------------------------------------
FROM python:3.15.3-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS final

ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH} \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SONGS_DIR=/app/songs \
    CHARTGEN_BIN=/app/.venv/bin/chartgen \
    NUMBA_CACHE_DIR=/tmp/numba_cache \
    PATH="/app/.venv/bin:$PATH"

COPY --from=oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d /usr/local/bin/bun /usr/local/bin/bun
COPY --from=python-production /app/.venv /app/.venv
COPY --from=melody /opt /opt
ENV MELODY_PYTHON=/opt/melody/bin/python
COPY --from=melody /app/lab /app/lab
COPY lab/index.html lab/style.css lab/lab.js lab/manual.js /app/lab/

RUN useradd --uid 1000 --create-home --shell /bin/sh bun && \
    mkdir -p /app/songs && \
    chown bun:bun /app/songs

WORKDIR /app/simulator

COPY --from=production-dependencies /app/simulator/node_modules ./node_modules
COPY simulator/package.json simulator/tsconfig.json ./
COPY simulator/src ./src

USER bun

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD bun -e "fetch('http://127.0.0.1:3000/api/songs').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "src/index.ts"]

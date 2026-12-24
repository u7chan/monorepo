ARG COMMIT_HASH=""

# -----------------------------------------------
# core stage
# -----------------------------------------------
FROM python:3.14-slim AS core

COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /bin/

WORKDIR /app

COPY .python-version pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-install-project

COPY src ./src
COPY scripts ./scripts
COPY tests ./tests
RUN uv sync --frozen && \
  uv run ruff format --check . && \
  uv run ruff check . && \
  uv run ty check . && \
  uv run pytest -n auto

RUN uv run chartgen demo -o demo.wav && \
  uv run chartgen build demo.wav -o songs/Demo

# -----------------------------------------------
# test stage
# -----------------------------------------------
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS test

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH}

WORKDIR /app/simulator

COPY simulator/package.json simulator/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

COPY simulator ./
# 手書きの JSON で確かめると、chartgen の出力だけが変わったときに食い違いを見逃す
COPY --from=core /app/songs /app/songs
RUN SONGS_DIR=/app/songs bun run ci

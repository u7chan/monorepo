# 会話ごとに起動する実行環境。CI/CD の対象ではなく、手元で bun run sandbox:build を使って作る。
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS agent-sandbox
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
ENV HOME=/workspace \
    TZ=Asia/Tokyo
WORKDIR /workspace
USER 1000:1000

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS test
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run ci

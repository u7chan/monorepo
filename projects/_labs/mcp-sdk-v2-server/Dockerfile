# final ステージを置くと CD の配布対象になるため、CI 検証用の test ステージだけにする
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS test

WORKDIR /app

ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH}

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

COPY . ./
RUN bun run ci

# 1 つのイメージを、コマンドで Discord Bot（既定）・agent-sandbox-controller・agent-sandbox に使い分ける。
# CD は 1 プロジェクトにつき 1 イメージしか作らない。controller が使っている間は agent-sandbox の
# イメージも使用中になり、ホストの古いイメージの掃除で消されない。

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app
COPY package.json bun.lock ./

FROM base AS test
RUN bun install --frozen-lockfile
COPY . .
RUN bun run ci

FROM base AS production-dependencies
RUN bun install --frozen-lockfile --production

FROM docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS docker-cli

# agent-sandbox で使う node を含むため、node のイメージを土台にして bun を加える。
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS final
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node /data /run/agent-sandbox-controller /workspace
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH} \
    DATA_DIR=/data \
    CONTROLLER_SOCKET=/run/agent-sandbox-controller/controller.sock \
    TZ=Asia/Tokyo
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
USER node
CMD ["bun", "--no-env-file", "src/discord/main.ts"]

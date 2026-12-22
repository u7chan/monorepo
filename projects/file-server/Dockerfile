# -----------------------------------------------
# base stage
# -----------------------------------------------
# Bun は final の実行バイナリ、Node.js はベース OS と `node` コマンドのために含む。どちらも可変タグ
# (`alpine`) のままだと同じコミットの再ビルドで中身が変わるため、版と digest で固定する。1.4.5 は
# Node2Shell の修正を含む Bun 安定版、26.14.0 は 2026-11-30 の Node.js リリース版。
# digest は linux/amd64 と arm64 を含むマルチアーキテクチャの manifest index で、プラットフォーム別
# manifest ではない。Bun と Node.js は別イメージなので個別に固定する。更新は Dependabot の
# `/projects/file-server` docker エントリで受ける。アプリの実行主体は Bun のまま変えない。
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS bun
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base

WORKDIR /app

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bunx /usr/local/bin/

RUN apk add --no-cache zip

# -----------------------------------------------
# test stage
#   - example: `docker build -t ex --target=test --progress plain .`
# -----------------------------------------------
FROM base AS test

ENV TZ=Asia/Tokyo

COPY . ./

RUN bun install --frozen-lockfile \
    && bun run lint \
    && bun run test

# -----------------------------------------------
# builder stage
# -----------------------------------------------
FROM base AS builder

COPY package.json bun.lock ./

RUN bun install --frozen-lockfile --production

# -----------------------------------------------
# final stage
# -----------------------------------------------
FROM base AS final

ENV TZ=Asia/Tokyo
ENV NODE_ENV=production
ENV UPLOAD_DIR=/app/uploads

COPY --from=builder /app/node_modules ./node_modules
COPY src ./src
COPY tsconfig.json ./tsconfig.json

RUN mkdir -p $UPLOAD_DIR /app/auth && \
    chown -R node:node $UPLOAD_DIR /app/auth

USER node

CMD ["bun", "run", "./src/index.tsx"]

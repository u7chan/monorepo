ARG COMMIT_HASH=""

# -----------------------------------------------
# base stage
# -----------------------------------------------
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

COPY package.json bun.lock ./

# -----------------------------------------------
# production dependencies stage
# -----------------------------------------------
FROM base AS production-dependencies

RUN bun install --frozen-lockfile --production

# -----------------------------------------------
# browser stage
#   - Chromium の版は playwright が決めるので、版を書かずに依存から入れる
# -----------------------------------------------
FROM production-dependencies AS browser

RUN bun node_modules/playwright/cli.js install --with-deps --only-shell chromium && \
    apt-get install -y --no-install-recommends fonts-noto-cjk && \
    rm -rf /var/lib/apt/lists/*

COPY fonts.conf /etc/fonts/local.conf

# -----------------------------------------------
# test stage
# -----------------------------------------------
FROM browser AS test

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH}

RUN bun install --frozen-lockfile

COPY . ./

RUN bun run check && bun run build

# -----------------------------------------------
# builder stage
#   - `test` から継承しない: CD の `final` ビルドで全テストが再実行されるのを防ぐ。
#     PR CI は `test` と `final` の両方をビルドして検証する。
# -----------------------------------------------
FROM base AS builder

RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src

RUN bun run build

# -----------------------------------------------
# final stage
# -----------------------------------------------
FROM browser AS final

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH} \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    BROWSER_FLOW_FLOWS_DIR=/app/flows \
    BROWSER_FLOW_DATA_DIR=/app/data \
    BROWSER_FLOW_KEYS_DIR=/app/keys

COPY tsconfig.json ./
COPY src ./src
COPY --from=builder /app/static ./static

# keys は作らない: マウントを忘れても鍵を保存できてしまい、コンテナを作り直すと失う
RUN install -d -o bun -g bun flows data

USER bun

EXPOSE 3000

CMD ["bun", "src/server/index.ts"]

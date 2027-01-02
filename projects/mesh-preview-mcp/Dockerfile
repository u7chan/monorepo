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
# -----------------------------------------------
FROM production-dependencies AS browser

RUN bun node_modules/playwright/cli.js install --with-deps --only-shell chromium && \
    apt-get update && \
    apt-get install -y --no-install-recommends fonts-dejavu-core && \
    rm -rf /var/lib/apt/lists/*

# -----------------------------------------------
# test stage
# -----------------------------------------------
FROM browser AS test

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH}

RUN bun install --frozen-lockfile

COPY . ./

RUN bun run ci

# -----------------------------------------------
# builder stage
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
    PORT=3000

COPY tsconfig.json ./
COPY src ./src
COPY --from=builder /app/static ./static

USER bun

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD bun -e "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "src/index.ts"]

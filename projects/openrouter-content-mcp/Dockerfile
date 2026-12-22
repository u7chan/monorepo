ARG COMMIT_HASH=""

# -----------------------------------------------
# base stage
# -----------------------------------------------
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS base

WORKDIR /app

COPY package.json bun.lock ./

# -----------------------------------------------
# test stage
# -----------------------------------------------
FROM base AS test

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH}

RUN bun install --frozen-lockfile --ignore-scripts

COPY . ./

RUN bun run ci

# -----------------------------------------------
# builder stage
# -----------------------------------------------
FROM base AS builder

RUN bun install --frozen-lockfile --ignore-scripts --production

# -----------------------------------------------
# final stage
# -----------------------------------------------
FROM base AS final

ARG COMMIT_HASH
ENV COMMIT_HASH=${COMMIT_HASH} \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY --from=builder /app/node_modules ./node_modules
COPY tsconfig.json ./
COPY src ./src
RUN mkdir data && chown bun:bun data

USER bun

EXPOSE 3000

CMD ["bun", "src/index.ts"]

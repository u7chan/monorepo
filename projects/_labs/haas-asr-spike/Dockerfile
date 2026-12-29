# イメージは 1 つで、Web（既定の CMD）と文字起こしサーバー（speech serve）の両方に使う。
# CD は 1 プロジェクトにつき 1 イメージしか作らないため、分けずにコマンドで切り替える。
# モデルは約 0.7GB あり、更新のたびに配布しないようイメージに入れず、初回起動時に取得する。
# speech はその取得に外部の curl コマンドを使う。
# digest は manifest index のもの。ARG で共通化すると Dependabot が更新できないので、FROM ごとに書く。

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app
COPY package.json bun.lock ./

FROM base AS test
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
RUN bun install --frozen-lockfile
COPY . .
RUN bun run check

FROM base AS production-dependencies
RUN bun install --frozen-lockfile --production

FROM base AS speech
RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:db12102b1eda51fb257ff3e69117c6247299a7d5a5aaf323a35a2ec7097ae775 \
    https://github.com/nyosegawa/speech.cpp/releases/download/v0.20.3/speech-0.20.3-linux-x64-cpu.zip /tmp/speech.zip
RUN unzip -q /tmp/speech.zip speech libspeech.so.4 -d /opt/speech && chmod 755 /opt/speech/speech

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS final
ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH} \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8791 \
    HEALTHCHECK_URL=http://127.0.0.1:8791/ \
    SPEECH_NO_UPDATE_CHECK=1 \
    PATH=/opt/speech:${PATH}
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o bun -g bun /home/bun/.cache /home/bun/.cache/speech.cpp /home/bun/.cache/speech.cpp/models \
    && install -d -o bun -g bun -m 700 /app/data
WORKDIR /app
COPY --from=speech /opt/speech /opt/speech
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY public ./public
COPY src/audio.ts ./src/audio.ts
COPY src/web ./src/web
USER bun
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD bun -e "fetch(process.env.HEALTHCHECK_URL).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "src/web/server.ts"]

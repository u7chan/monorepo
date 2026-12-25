---
name: dockerfile-designer
description: >
  `projects/` 配下の Dockerfile / .dockerignore / pre-docker-build.sh を新規作成・変更・レビューする時、
  またはプロジェクトを CI/CD の Docker ビルド対象に加える時に使う。
---

# Dockerfile Designer

monorepo の CI/CD に載る Dockerfile を書くための導線です。CI/CD の仕様の正は `docs/about-cicd.md` です。

## 進め方

1. イメージを配布するか決める。配布するなら `test` と `final`、検証だけなら `test` のみを作る。
2. 下の雛形か「手本」の Dockerfile を元に、`Dockerfile` と `.dockerignore` を書く。
3. ベースイメージを固定し、Dependabot に `docker` エントリを足す。
4. 「確認」のコマンドを通す。

## CI/CD との約束

- `test` でテストと lint を実行する。`test` がないと CI は既定ステージをビルドするため、**テストが動かないまま成功する**。
- `final` が配布イメージになる。`final` がないプロジェクトは CD の対象外で、エラーも出ない。
- PR では `test` と `final` の両方をビルドする。CD がビルドするのは `final` だけなので、`final` が参照しない `test` は CD では走らない。
- ステージは `AS test` / `AS final` と、大文字の `AS` と半角スペース 1 つで書く。CI/CD は文字列の部分一致で判定するため、小文字の `as` は見つからず、コメント中の `AS final` には一致する。
- ビルドコンテキストはプロジェクトのディレクトリで、外のファイルは `COPY` できない。
- イメージ名はディレクトリ名になる。`_labs/` や `_samples/` も含めて、同じ名前のプロジェクトを作らない。
- `COMMIT_HASH` がビルド引数で渡る。`FROM` より前の `ARG` はステージ内から見えないので、使うステージの中で宣言する。
- `docs/` は `final` に入れない。`docs/` だけの push では CD が起動せず、イメージが古いまま残る。

## 雛形（Bun）

`<...>` を置き換える。版と digest は `projects/cost-master/Dockerfile` の現在の値に揃える（通常版と slim 版で digest は別）。

```dockerfile
FROM oven/bun:<version>@sha256:<digest> AS base
WORKDIR /app
COPY package.json bun.lock ./

FROM base AS test
RUN bun install --frozen-lockfile
COPY . .
RUN bun run check

FROM base AS production-dependencies
RUN bun install --frozen-lockfile --production

FROM oven/bun:<version>-slim@sha256:<slim-digest> AS final
ARG COMMIT_HASH=""
ENV COMMIT_HASH=${COMMIT_HASH} \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD bun -e "fetch('http://127.0.0.1:3000/<health-path>').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "src/<entry>.ts"]
```

`.dockerignore`:

```gitignore
node_modules
data
.env
.env.*
!.env.example
*.log
.git
```

## 書くときの決まり

- **ベースイメージ**: 版と digest の両方で固定する。digest はプラットフォーム別ではなく manifest index のものを使う。`ARG` で共通化すると Dependabot が更新できないので、各 `FROM` に直接書く。
- **Dependabot**: `docker` エントリは自動メンテナンスの対象外なので、`docs/dependabot-guide.md` の「Docker」に従って手で足す。
- **final の中身**: 本番依存と実行に要るファイルだけを個別に `COPY` する。`COPY . .` や、開発用の依存を入れたステージの継承はしない。
- **実行ユーザー**: 非 root にする。書き込むディレクトリだけを作成して `chown` する。
- **HEALTHCHECK**: HTTP サーバーなら付ける。ヘルス用のパスがなければ行ごと削る。
- **コメント**: `#` は行頭にだけ書く。命令の後ろに書くとコメントにならず、引数として解釈される。

## pre-docker-build.sh

コンテキスト外のファイルが要る場合だけ、プロジェクト直下に置く。CI/CD が `docker build` の前に実行する。

- コンテナではなくランナー上で動く。Bun や uv が入っている前提で書かない。
- PR では `test` と `final` の前に 1 回ずつ、計 2 回走る。2 回目でも失敗しないように書く。
- 手元の `docker build` では実行されない。

## 手本

| 用途 | 参照先 |
| --- | --- |
| Bun のサーバー | `projects/cost-master/` |
| 永続ボリューム、外部への HTTPS（slim に `ca-certificates` を追加） | `projects/u7agent-relay/` |
| Playwright / Chromium の同梱 | `projects/browser-flow/` |
| Node.js で実行、Vite でビルド | `projects/portfolio/` |
| 静的ファイルを nginx で配信 | `projects/_labs/raw-webgl2-shader/` |
| Python（uv） | `projects/_samples/fastapi-api-base/` |
| `test` のみ（CI 専用） | `projects/_samples/cicd-ci-sample/` |

ベースイメージを固定していないものもある。構成だけを参考にし、固定は上の決まりに従う。

## 確認

```bash
docker build --target test --progress plain projects/<name>
```

`final` がある場合は、続けて配布イメージも確認する。

```bash
docker build --target final --build-arg COMMIT_HASH="$(git rev-parse --short HEAD)" -t <name>:local projects/<name>
docker run --rm --entrypoint id <name>:local -u   # 0 なら root のまま
docker run --rm -p 3000:3000 <name>:local
```

実行できなかった確認は、済んだことにせず PR の Verification に書く。

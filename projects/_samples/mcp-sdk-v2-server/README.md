# mcp-sdk-v2-server

[MCP TypeScript SDK v2](https://github.com/modelcontextprotocol/typescript-sdk) と Hono で作る、Streamable HTTP 専用の MCP サーバーのサンプルです。セッションと認証は持ちません。

## 必要なもの

Bun 1.5 以上（型チェック・lint・format も Bun 内蔵のコマンドを使います）

## 使い方

```sh
bun install
bun run dev
```

エンドポイントは `http://127.0.0.1:3000/mcp` です。Claude Code からは次のように登録します。

```sh
claude mcp add --transport http mcp-sdk-v2-server http://127.0.0.1:3000/mcp
```

## ツール

| 名前            | 種類   | 内容                                                                                       |
| --------------- | ------ | ------------------------------------------------------------------------------------------ |
| `calculate`     | 同期   | 2 つの数値を四則演算し、すぐに返す                                                         |
| `process_steps` | 非同期 | `steps` 回の処理を `intervalMs` 間隔で模擬し、進捗を通知して完了後に返す。キャンセルに対応 |

`process_steps` は完了まで応答を待つ方式です。受付 ID を先に返す Tasks 拡張は、SDK で実験的扱いのため使っていません。

## 環境変数

| 名前            | 既定値      | 内容                                                                   |
| --------------- | ----------- | ---------------------------------------------------------------------- |
| `HOST`          | `127.0.0.1` | 待ち受けるアドレス                                                     |
| `PORT`          | `3000`      | 待ち受けるポート                                                       |
| `ALLOWED_HOSTS` | なし        | localhost 以外で受け付けるホスト名。ポートなし、カンマ区切りで指定する |

許可していない `Host` / `Origin` は 403 になります。認証がないため、信頼できないネットワークには公開しないでください。

## Docker

`main` にマージすると、CD が GHCR に `latest` と `sha-<commit>` のタグでイメージを配布します。

```sh
docker run --rm -p 127.0.0.1:3000:3000 ghcr.io/u7chan/monorepo/mcp-sdk-v2-server:latest
```

コンテナ内では `HOST=0.0.0.0` で待ち受けます。localhost 以外のホスト名でアクセスする場合は、`-e ALLOWED_HOSTS=mcp.example.com` のように指定してください。

手元でビルドする場合は次のとおりです。

```sh
docker build --target=final -t mcp-sdk-v2-server .
```

## 開発

```sh
bun check
bun lint
bun fmt
bun test
bun run ci # 上の 4 つをまとめて検証（format は確認のみ）
```

`package.json` に `check` / `lint` / `fmt` という名前の script を足すと、内蔵コマンドの代わりにその script が実行されます。

## 注意

`@modelcontextprotocol/hono` 2.0.2 の peer dependency は Hono 4 向けです。Bun では Hono 5 と一緒にインストールできますが、npm では `ERESOLVE` になります。

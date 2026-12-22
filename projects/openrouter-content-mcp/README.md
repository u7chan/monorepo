# openrouter-content-mcp

OpenRouter の API キーを使って、画像・読み上げ音声・BGM を生成する MCP サーバーです。[mcp-sdk-v2-server](../_labs/mcp-sdk-v2-server/) を土台にした Streamable HTTP 専用のサーバーで、セッションと認証は持ちません。

## 必要なもの

- Bun 1.5 以上
- [OpenRouter の API キー](https://openrouter.ai/settings/keys)

## 使い方

```sh
bun install
cp .env.example .env # OPENROUTER_API_KEY を設定する
bun run dev
```

エンドポイントは `http://127.0.0.1:3000/mcp` です。Claude Code からは次のように登録します。

```sh
claude mcp add --transport http openrouter-content http://127.0.0.1:3000/mcp
```

## ツール

| 名前              | 引数                                               | 返すもの                                    |
| ----------------- | -------------------------------------------------- | ------------------------------------------- |
| `generate_image`  | `prompt`、`aspectRatio`（任意）、`quality`（任意） | 画像 1 枚                                   |
| `generate_speech` | `text`（1,200 文字まで）、`voice`（任意）          | 読み上げ音声（MP3。PCM だけのモデルは WAV） |
| `generate_bgm`    | `prompt`（1,000 文字まで）                         | ボーカルなしの BGM（MP3）                   |

- 3 つとも非同期ツールです。完了まで応答を待ち、その間は 5 秒ごとに経過を通知します。クライアントが中断すると、OpenRouter への要求も止めます。
- 180 秒で終わらない生成は打ち切ります。打ち切りや中断をしても、料金が発生している場合があります。
- 生成物は MCP の image / audio コンテンツ（base64）で返します。サーバー側には保存しません。

## 環境変数

| 名前                 | 既定値                         | 内容                                                                   |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| `OPENROUTER_API_KEY` | なし（必須）                   | OpenRouter の API キー                                                 |
| `HOST`               | `127.0.0.1`                    | 待ち受けるアドレス                                                     |
| `PORT`               | `3000`                         | 待ち受けるポート                                                       |
| `ALLOWED_HOSTS`      | なし                           | localhost 以外で受け付けるホスト名。ポートなし、カンマ区切りで指定する |
| `IMAGE_MODEL`        | `openai/gpt-image-2.6-flare`   | 画像のモデル                                                           |
| `SPEECH_MODEL`       | `google/gemini-3.8-flash-tts`  | 読み上げのモデル                                                       |
| `SPEECH_VOICE`       | `Zephyr`（既定のモデルのとき） | `voice` を省略したときの話者。別のモデルで未指定なら話者を送らない     |
| `BGM_MODEL`          | `google/lyria-3-clip-preview`  | BGM のモデル。既定のモデルは約 30 秒の曲を返す                         |

使えるモデルは OpenRouter の一覧で確認できます: [画像](https://openrouter.ai/api/v1/models?output_modalities=image) / [読み上げ](https://openrouter.ai/api/v1/models?output_modalities=speech) / [BGM](https://openrouter.ai/api/v1/models?output_modalities=audio)

許可していない `Host` / `Origin` は 403 になります。認証がなく、接続できる人は誰でもこの API キーで課金を発生させられるため、信頼できないネットワークには公開しないでください。

## Docker

`main` にマージすると、CD が GHCR に `latest` と `sha-<commit>` のタグでイメージを配布します。

```sh
docker run --rm -p 127.0.0.1:3000:3000 --env-file .env -e HOST=0.0.0.0 ghcr.io/u7chan/monorepo/openrouter-content-mcp:latest
```

`.env` の `HOST=127.0.0.1` のままではコンテナの外から接続できないため、`HOST` を上書きしています。

## 開発

```sh
bun check
bun lint
bun fmt
bun test
bun run ci # 上の 4 つをまとめて検証（format は確認のみ）
```

テストは OpenRouter への通信を差し替えるため、API キーも料金も不要です。

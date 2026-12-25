# openrouter-content-mcp

OpenRouter の API キーを使って、画像・読み上げ音声・BGM を生成し、残高を確かめる MCP サーバーです。[mcp-sdk-v2-server](../_samples/mcp-sdk-v2-server/) を土台にした Streamable HTTP 専用のサーバーで、セッションと認証は持ちません。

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

## 設定画面

`http://127.0.0.1:3000/` を開くと、ツールが使う画像・読み上げ・BGM のモデルと話者を選べます。保存した値は次のツール呼び出しから使い、接続し直す必要はありません。

モデル一覧の上にある「価格の取得元」を開き、[cost-master](../cost-master/) の URL（`/api/models` まで）を指定すると、価格を表示して安い順に並べます。

- 単価の単位が違うモデルは比べられないため、単位ごとに分けて、最安の設定の単価で並べます。
- cost-master で「出さない」にしたモデルは一覧から除きます。使用中のモデルは残し、ツールからもそのまま使えます。
- cost-master は BGM の価格を持たないため、BGM だけは OpenRouter の一覧にある 1 回ごとの料金を使います。候補もこの料金を持つモデルに絞るため、料金体系が変わったモデルは一覧から漏れることがあります。漏れたモデルは `BGM_MODEL` で指定できます。
- モデルの一覧と価格は、画面を開いたとき、[残高と一覧を更新]（スマホでは右上の矢印のボタン）、cost-master の URL の保存で取り直します。ツールの呼び出しでは取得しません。

画面の上部に、API キーの残りと期限、口座の残高を表示します。画面を開いたとき、[残高と一覧を更新]、「〇〇を試す」の生成が終わったときに取り直します。OpenRouter 側の集計が遅れると、直前の生成は反映されていないことがあります。

- 実際に使えるのは、API キーの残りと口座の残高の小さいほうまでです。
- 口座の残高は、OpenRouter の資料では管理キー専用とされる API から取ります。通常のキーでも取れることを確認していますが、取れないときは表示を省きます。管理キーはキーの発行や削除までできるため、このサーバーには設定しないでください。
- 使いすぎを防ぐため、OpenRouter 側でこの API キーに上限を付けることを勧めます。

「〇〇を試す」では、選んでいる種類をその場で 1 回生成し、画像の表示や音声の再生で確かめられます。API キーとモデルの疎通確認にも使えます。

- 専用 API（`POST /api/playground/generate`）から MCP ツールと同じ生成処理を呼び、**生成のたびに課金されます**。
- 既定のモデル設定とは独立して、単価の安い順に並んだ一覧からモデルを選んで試せます。既定のモデルには「既定」と付きます。
- 読み上げで既定とは別のモデルを選んだときは、既定の話者を暗黙に送らず、そのモデルに対応する話者候補を表示します。
- プロンプトは固定サンプル、過去に使った文、自由入力から選べます。自由入力した文は [生成] を押すと履歴に残り、[履歴を管理] で消せます。
- 履歴はブラウザの `localStorage` に保存し、別の端末やブラウザとは共有しません。生成の結果は保存せず、次の生成か再読み込みで消えます。

保存先は `DATA_DIR` の `settings.json` です。保存した項目は環境変数より優先し、保存していない項目は環境変数の値を使います。環境変数の値に戻すには、このファイルを消して再起動します。

ホーム画面に追加すると、専用のアイコンから単独の画面で開けます。Chrome 系でアプリとしてインストールするには、`localhost` 以外では HTTPS が必要です。Service Worker はないため、オフラインでは動きません。

## ツール

| 名前              | 引数                                               | 返すもの                                                                     |
| ----------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| `generate_image`  | `prompt`、`aspectRatio`（任意）、`quality`（任意） | 画像 1 枚                                                                    |
| `generate_speech` | `text`（1,200 文字まで）、`voice`（任意）          | 読み上げ音声（MP3。PCM だけのモデルは WAV）                                  |
| `generate_bgm`    | `prompt`（1,000 文字まで）                         | ボーカルなしの BGM（MP3）                                                    |
| `get_balance`     | なし                                               | API キーの上限・残り・使用額・期限と、口座の残高（取れるときだけ）。課金なし |

- `generate_` で始まる 3 つは非同期ツールです。完了まで応答を待ち、その間は 5 秒ごとに経過を通知します。クライアントが中断すると、OpenRouter への要求も止めます。
- 180 秒で終わらない生成は打ち切ります。打ち切りや中断をしても、料金が発生している場合があります。
- 生成物は MCP の image / audio コンテンツ（base64）で返します。サーバー側には保存しません。

## 環境変数

| 名前                 | 既定値                         | 内容                                                                   |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| `OPENROUTER_API_KEY` | なし（必須）                   | OpenRouter の API キー                                                 |
| `HOST`               | `127.0.0.1`                    | 待ち受けるアドレス                                                     |
| `PORT`               | `3000`                         | 待ち受けるポート                                                       |
| `ALLOWED_HOSTS`      | なし                           | localhost 以外で受け付けるホスト名。ポートなし、カンマ区切りで指定する |
| `DATA_DIR`           | `./data`                       | 設定画面で保存した値の置き場                                           |
| `IMAGE_MODEL`        | `openai/gpt-image-2.6-flare`   | 画像のモデル                                                           |
| `SPEECH_MODEL`       | `google/gemini-3.8-flash-tts`  | 読み上げのモデル                                                       |
| `SPEECH_VOICE`       | `Zephyr`（既定のモデルのとき） | `voice` を省略したときの話者。別のモデルで未指定なら話者を送らない     |
| `BGM_MODEL`          | `google/lyria-3-clip-preview`  | BGM のモデル。既定のモデルは約 30 秒の曲を返す                         |

使えるモデルは設定画面か OpenRouter の一覧で確認できます: [画像](https://openrouter.ai/api/v1/images/models) / [読み上げ](https://openrouter.ai/api/v1/models?output_modalities=speech) / [BGM](https://openrouter.ai/api/v1/models?output_modalities=audio)

許可していない `Host` / `Origin` は 403 になります。認証がなく、接続できる人は誰でもこの API キーで課金を発生させ、モデルを変え、残高を見て、指定した URL へサーバーから GET を送れるため、信頼できないネットワークには公開しないでください。

## Docker

`main` にマージすると、CD が GHCR に `latest` と `sha-<commit>` のタグでイメージを配布します。

```sh
docker run --rm -p 127.0.0.1:3000:3000 --env-file .env -e HOST=0.0.0.0 -v openrouter-content-mcp:/app/data ghcr.io/u7chan/monorepo/openrouter-content-mcp:latest
```

- `.env` の `HOST=127.0.0.1` のままではコンテナの外から接続できないため、`HOST` を上書きしています。
- `/app/data` に volume を付けないと、設定画面で保存した値はコンテナと一緒に消えます。ホストのディレクトリを使う場合は、uid 1000（`bun`）が書き込めるようにしてください。

## 開発

```sh
bun check
bun lint
bun fmt
bun test
bun run ci # 上の 4 つをまとめて検証（format は確認のみ）
```

テストは OpenRouter への通信を差し替えるため、API キーも料金も不要です。

アイコンの元の図は `src/client/assets/icon.svg` です。変えたら PNG と ICO も書き出し直します。

- `icon-192` と `icon-512` は角丸つき。`apple-touch-icon`（180px）は OS が角を切るため、全面を塗る
- `icon-maskable-512` は全面を塗り、図を 0.85 倍にして中央の安全領域（直径 80%）に収める
- favicon は角丸つきで、図を 1.2 倍にする。線の太さは 32px と 48px で 2.2、16px で 2.6 にする

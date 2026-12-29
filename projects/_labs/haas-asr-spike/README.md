# haas-asr-spike

日本語音声認識モデル [Haas-ja-v1.5](https://huggingface.co/third-intelligence/Haas-ja-v1.5) を [speech.cpp](https://github.com/nyosegawa/speech.cpp) で動かし、手元の CPU だけで文字起こしが実用になるかを確かめるスパイクです（[#3129](https://github.com/u7chan/monorepo/issues/3129)）。ブラウザで最大 60 秒を録音し、まとめて文字起こしする Web サンプルが付いています。

## 結論（2026-12-29 時点）

**「最大 60 秒を録音し、まとめて送る」用途なら、speech.cpp + CPU で足ります。GPU は要りません。** 60 秒の録音は約 12 秒で文字になりました。

| 使い方 | 判断 | 理由 |
| --- | --- | --- |
| 60 秒までの録音を丸ごと送る | **採用** | 文字の欠落が 0.1% と少なく、構成も単純 |
| 録音を VAD で分割して送る | 条件付き | 約 2 倍速い。ただし音量差のある音声で文が消える |
| Live（既定の方式） | 有望 | 話している途中に文字が出る。測定は 4 発話だけ |
| Live（`--chunk-size-ms 160`） | CPU では不可 | 処理が実時間の 0.3〜0.4 倍速で、追いつかない |
| Python（公式 `haas_asr`） | 作らない | 上の用途では speech.cpp に不足がない。実測の比較はしていない |

## 使い方

Linux x64、Bun 1.5.0、ffmpeg で確認しています。

### 1. 文字起こしサーバー

```sh
cd projects/_labs/haas-asr-spike
mkdir -p tools && cd tools
curl -LO https://github.com/nyosegawa/speech.cpp/releases/download/v0.20.3/speech-0.20.3-linux-x64-cpu.zip
curl -LO https://github.com/nyosegawa/speech.cpp/releases/download/v0.20.3/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
mkdir -p speech && python3 -m zipfile -e speech-0.20.3-linux-x64-cpu.zip speech/ && chmod +x speech/speech
./speech/speech serve haas-ja-v1.5 silero-vad
```

初回だけモデル（約 0.7GB）を `~/.cache/speech.cpp` に取得します。`silero-vad` は Live と VAD 分割に使います。

### 2. Web サンプル

別のターミナルで起動し、`http://localhost:8791/` を開きます。

```sh
cd projects/_labs/haas-asr-spike
bun install --frozen-lockfile
bun run start
```

赤いボタンで録音を始めると、マイクに入った声の大きさが波形で流れます。もう一度押すか 60 秒たつと文字起こしします。波形が低いままなら、声が小さいかマイクから遠い状態です。ホーム画面に追加すると、アプリとして開けます（オフラインでは使えません）。結果は編集・コピーでき、続けて録音すると後ろに追記します。「整える」は、「えーと」などのつなぎ言葉を省く書き方（`intended`）です。画面の下には、文字起こしサーバーが読み込んでいるモデルの名前・パラメータ数・実行環境（CPU など）が出ます。押すか右上の歯車から設定を開くと、量子化やスレッド数などの詳細、外観の切り替え、ログアウトがあります。

#### PIN

最初に開いたときに 6 桁の PIN を登録し、以後はその PIN でログインします。ログインは 30 日間続き、5 回間違えるとその接続元は 15 分間ログインできません（再起動すると数え直します）。

- PIN のハッシュと Cookie の署名鍵は `data/auth.json` に保存します。場所は `DATA_DIR` で変えられます
- PIN を忘れた場合や、保存データを読み取れないと表示された場合は、`auth.json` を消して登録し直します。ほかの端末のログインもすべて切れます
- **最初に開いた人が PIN を決められます。** ほかの人が届く場所に置く前に、登録を済ませてください

待ち受けポートは `PORT`、文字起こしサーバーは `SPEECH_URL`（既定 `http://127.0.0.1:8080`）で変えられます。

**別の PC から使う**ときは、その PC で SSH ポート転送をし、`http://localhost:8791/` を開きます。

```sh
ssh -L 8791:127.0.0.1:8791 <user>@<server>
```

ブラウザのマイクは HTTPS か `localhost` でしか使えず、このサンプルも既定では `localhost` とループバックアドレス以外の Host を拒否します。

**HTTPS のリバースプロキシ経由で使う**ときは、公開するホスト名を `ALLOWED_HOST` に 1 つ指定します。ホスト名だけを書き、プロキシは標準の 443 番で受けて、元の Host ヘッダーを渡してください。

```sh
ALLOWED_HOST=asr.example.com bun run start
```

プロキシが別のマシンやコンテナにある場合だけ、`HOST` で待ち受けアドレス（既定 `127.0.0.1`）も変えます。

プロキシ経由では、全員が同じ接続元に見えます。誰かが PIN を 5 回間違えると全員がログインできなくなるため、`TRUST_PROXY=1` を付けて `X-Forwarded-For` の末尾を接続元として使います。プロキシが接続元を追記または上書きし、このサンプルへ直接は届かない構成に限ってください。直接届くと、ヘッダーを偽って試行制限を避けられます。

> [!WARNING]
> 画面の守りは 6 桁の PIN だけなので、インターネットへ直接公開せず、信頼できるネットワークに限るか、プロキシ側でも認証してください。文字起こしサーバー（8080）には認証がありません。`127.0.0.1` か、Web サンプルだけが届くネットワークに置きます。

### 3. コンテナ

イメージは 1 つで、Web サンプル（既定）と文字起こしサーバーの両方に使います。linux/amd64 専用です。

```sh
docker build --target final -t haas-asr-spike:local .
docker network create haas-asr
docker run -d --name speech --network haas-asr -v haas-asr-models:/home/bun/.cache/speech.cpp/models \
  -e HEALTHCHECK_URL=http://127.0.0.1:8080/health \
  haas-asr-spike:local speech serve haas-ja-v1.5 --host 0.0.0.0 --port 8080
docker run -d --name haas-asr-web --network haas-asr -p 127.0.0.1:8791:8791 \
  -v haas-asr-data:/app/data \
  -e SPEECH_URL=http://speech:8080 haas-asr-spike:local
```

- ヘルスチェックの既定は Web サンプル向けです。文字起こしサーバーでは `HEALTHCHECK_URL` を上のように変えます。`PORT` を変えたときも合わせます
- モデルはイメージに含めず、初回起動時に取得します。ホストのディレクトリを mount する場合は、UID 1000 で書けるようにします
- `/app/data` の volume を付けないと、コンテナを作り直すたびに PIN と API キーが消え、次に開いた人が登録できる状態に戻ります。ホストのディレクトリを使う場合は、こちらも UID 1000 で書けるようにします
- CPU を制限するときは、`speech serve` に同じ数の `--threads` を付けます。`speech` は 8080 を公開しないでください
- speech.cpp の版は Dependabot の対象外です。上げるときは `Dockerfile` の URL と sha256 を一緒に変えます

### 4. 外部 API

スクリプトやほかのアプリから、OpenAI 互換の API で文字起こしを呼べます。設定（右上の歯車）の「外部 API」でキーを作ると使えるようになります。キーを作るまでは無効です。

```sh
curl https://asr.example.com/v1/audio/transcriptions \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -F model=Haas-ja-v1.5 \
  -F file=@recording.mp3
```

```json
{"text":"こんにちは"}
```

設定には、URL が入ったこの例とコピーボタンがあります。OpenAI の SDK では、`baseURL` に `https://asr.example.com/v1`、`apiKey` にキーを指定します。

- キーは 1 本で、停止・再開・再生成ができます。全体を表示するのは作成・再生成の直後だけです。サーバーには SHA-256 のハッシュだけを `data/api-key.json` に保存します
- 音声は ffmpeg が読める形式で、60 秒・25MB まで
- 同時に受け付けるのは 2 件までです。超えると 429 と `Retry-After` を返します。文字起こしは 1 件ずつ処理するため、外部からの処理中は画面側も待ちます
- 使える項目は `file`・`response_format`（`json` / `text`）・`language`（`ja`）・`transcript_mode`（`verbatim` / `intended`）です。`stream=true` やほかの `response_format`・`language` は 400 になります。`model`・`temperature` などそれ以外の項目は無視します
- Host の制限は画面と同じです。`localhost` か `ALLOWED_HOST` の名前で呼んでください
- プロキシ側でもログインを求めている場合は、`/v1/` をその対象から外します。外しても API キーは必要です
- ほかのサイトのブラウザからは呼べません（CORS 非対応）。キーが利用者に見えてしまうためです

### 5. ファイルと計測

```sh
bun run transcribe recording.mp3   # OpenAI SDK で文字起こし（VAD 分割あり）
bun run samples                    # 計測用の公開音声 80 本を samples/ に取得
bun run bench:files short 25       # 短い音声。ほかに minute / long / noise
bun run bench:live 4               # Live の遅延
bun run check
```

サーバーのポートを変えた場合は、`BASE_URL=http://127.0.0.1:<port>/v1` を付けます。

## 構成

```text
ブラウザ（hono/jsx/dom, MediaRecorder）
  └ POST /api/transcribe ─ Bun + Hono ─ ffmpeg で 16kHz モノラル WAV に変換
                              └ POST /v1/audio/transcriptions ─ speech serve（CPU）
スクリプトなど
  └ POST /v1/audio/transcriptions（API キー）─ 同じ Bun + Hono で、以降は画面と同じ
```

録音は変換の間だけ一時ディレクトリに置き、すぐ消します。文字起こし結果はサーバーに保存しません。サーバーに残すのは PIN と API キーの情報だけです。

## 測定結果

- 環境: Core i7-10750H（6 コア 12 スレッド）、WSL2、メモリ約 10GB、GPU 不使用。speech.cpp 0.20.3、Q8_0
- 音声: [FLEURS](https://huggingface.co/datasets/google/fleurs) 日本語テストセット（CC-BY-4.0）の読み上げ
- CER は、句読点・空白・全半角の違いを除いた簡易な文字誤り率です。漢字と仮名の表記ゆれも誤りに数えるため、公称値とは比べられません

### ファイル単位

| 条件 | 音声 | 速度 | CER | 欠落 |
| --- | --- | --- | --- | --- |
| 短い音声 25 本 | 310 秒 | 7.2 倍速 | 3.2% | 0.8% |
| 同、`intended` | 310 秒 | 7.7 倍速 | 2.8% | 0.8% |
| 白色雑音 SNR 10dB、15 本 | 173 秒 | 7.6 倍速 | 2.6% | 0.4% |
| 白色雑音 SNR 0dB、15 本 | 173 秒 | 7.5 倍速 | 3.5% | 0.6% |
| 60 秒以内に連結、丸ごと | 266 秒 | 5.5 倍速 | 2.5% | 0.1% |
| 同、VAD 分割 | 266 秒 | 11.6 倍速 | 8.6% | **6.7%** |
| 同、VAD 分割（しきい値 0.2） | 266 秒 | 9.9 倍速 | 7.1% | 4.7% |
| 同、クリップの音量を揃えて VAD 分割 | 266 秒 | 11.9 倍速 | 1.9% | 0.2% |
| 117 秒の 1 本を丸ごと | 117 秒 | 5.0 倍速 | 2.7% | 0.0% |
| 266 秒の 1 本を丸ごと | 266 秒 | 3.3 倍速 | 2.9% | 0.4% |

メモリの最大値は、短い音声で約 0.8GB、117 秒で約 1.3GB、266 秒で約 2.1GB でした。丸ごと渡すと、長いほど遅くなりメモリも増えます。

**VAD 分割で文が消える主因は音量差です。** 使った音声には約 -60dB の極端に小さいクリップが 3 本あり、消えた文の多くはそこでした。同じクリップも単体なら VAD は声を検出し、音量を揃えて連結すると欠落はほぼなくなります。マイクから離れたときなど、途中で声が小さくなる録音では同じことが起こりえます。

### 別の CPU での速度

短い音声 25 本（310 秒）を、別の PC の Linux コンテナでも 1 回計測しました。GPU は使わず、`--threads` も指定していません。

| CPU | `verbatim` | `intended` | サーバーの最大メモリ |
| --- | --- | --- | --- |
| Core i7-10750H（6 コア 12 スレッド、WSL2） | 7.2 倍速 | 7.7 倍速 | 約 0.8GB |
| Ryzen 7 7730U（8 コア 16 スレッド、上限 12 CPU 分） | 15.1 倍速 | 14.1 倍速 | 約 0.9GB |

CER と欠落は同じ値でした。

デプロイ先の Intel N100（4 コア、`--threads 3`・3 CPU に制限）では、HTTPS 経由で送った録音の待ち時間が次のとおりでした。

| 録音 | 待ち時間 |
| --- | --- |
| 10 秒 | 2.7 秒 |
| 30 秒 | 8.7 秒 |
| 60 秒 | 19.2 秒（2 回計測） |

i7-10750H を 3 CPU・`--threads 3` に制限したコンテナでは、60 秒の録音に 15.3 秒かかりました（1 回計測。制限なしでは 11.7 秒）。Ryzen では、60 秒の録音・VAD 分割・Live は測っていません。

### カスタム語彙

カスタム語彙（`keywords[]`）は、`九龍=クーロン` と `サンピエトロ` の 2 語で試し、どちらの誤りも直りました。

### Live

56 秒・4 発話を実時間で送り、送信後 15 秒まで受信した結果です。話し終わりは VAD の検出時刻から求めています。

| 方式 | 話し始め → 最初の文字 | 話し終わり → 確定 | CER |
| --- | --- | --- | --- |
| 既定（発話を読み直す） | 中央値 0.9 秒 / 最大 1.2 秒 | 中央値 1.5 秒 / 最大 1.8 秒 | 1.4% |
| `--chunk-size-ms 160` | 最大 32.6 秒 | 最大 24.7 秒。送信終了の 15 秒後までに確定したのは 4 発話中 2 発話だけ | 参考外 |

ストリーミング方式は 160ms ごとに直前の最大 5.6 秒を計算し直すため、10.4 秒の音声に Q8_0 で 32.9 秒、Q4_K で 27.6 秒かかりました（6 スレッド）。Q4_K にしても追いつきません。12 スレッドでは通常の認識も 8.2 倍速から 2.7 倍速に落ちたため、`--threads` を論理コア数まで上げないでください。

## 制限事項

speech.cpp:

- 入力は WAV だけで、25MB まで（16kHz・モノラル・16bit で約 13 分）。超えると 413 になる
- `temperature`・`stream`・`response_format=srt` は 400、`Haas-ja-v1.5` 以外の `model` は 404 になる。これらを固定で送る OpenAI 互換クライアントでは、`speech serve` を直接使わず上の外部 API を使う（`model` と `temperature` は無視する）
- 処理は 1 件ずつ。同時に送ると順番待ちになる
- 認証と TLS がない。`127.0.0.1` のまま使い、`0.0.0.0` で公開しない
- SSH 転送で `/v1/realtime` を直接使う場合、両端のポート番号を揃えないと 403 になる

Web サンプル:

- 利用者は 1 人の想定で、PIN は全員で共通。既定では `127.0.0.1` だけで待ち受け、`localhost` とループバックアドレス以外の Host を拒否する
- 録音は 60 秒まで
- 丸ごと送るため、文字は録音が終わるまで出ない
- 文字起こしに失敗した録音は残らず、録り直しになる

## 落としどころと次の一手

1. **今は 60 秒までを丸ごと送る。** 約 12 秒の待ち時間と引き換えに、文が消えるおそれを小さくできる
2. **待ち時間を縮めたくなったら、VAD 分割の前に音量を揃える処理を試す。** 上の実験はクリップごとに揃えたもので、1 本の録音の中の音量差を ffmpeg などで揃えても効くかは未確認
3. **話しながら文字を出したくなったら、Live の既定の方式を使う。** ここも VAD で区切るので、小さい声の欠落を先に確かめる
4. **それでも遅ければ GPU（Vulkan 版）を試す。** 必要な VRAM は公称約 0.8GB

## 動作確認

- 実際のマイク: サーバーと同じ PC に USB マイクをつなぎ、短い発話を続けて 2 回録音して、結果の表示と追記を確認した。「文字起こし」と思われる語が「持ち起こし」になるなど、同音・類音の誤りは残る
- 別の PC で起動: HTTPS のリバースプロキシ経由で開き、録音から結果の表示まで確認した。8.3 秒の録音の処理は 0.5 秒だった（Ryzen 7 7730U、CPU のみ）。Origin の照合を厳しくした後の版では、プロキシ経由は未確認
- 本番（N100）の画面: 実際の録音で 6.5 秒が 1.7 秒、59.8 秒が 18.7 秒で処理された。短い話し言葉は自然に読めた。歌声は大きく崩れたので、歌詞の書き起こしには向かない
- 疑似マイク: Chromium に上記の公開音声を流し、11 秒の手動停止と 60 秒の自動停止を確認した

## 未確認

- SSH ポート転送での利用
- 実際のマイクでの 60 秒近い話し声と、途中で声が小さくなる録音
- Safari / Firefox、スマートフォン
- 会話調・複数話者・生活雑音の音声、話者フォーカス
- Python 版（公式デモ）との精度・速度の比較、GPU での速度

録音・文字起こし本文・モデルファイルはコミットしないでください（`samples/` と `tools/` は Git 管理外です）。

# u7agent

pi SDK を BFF に埋め込んだ小さなブラウザ GUI です（`projects/u7agent`）。client は Vite + React 19 + TypeScript + Tailwind CSS v4、BFF は Hono + TypeScript です。client は `hono/client` で型安全に API を呼びます。

セッションは BFF 専用の会話ストア（`PI_SESSION_STORE`）へ保存するため、再起動後も一覧・履歴・続きの送信を復元できます。エージェント定義と設定はアプリデータの SQLite（`<PI_SESSION_STORE>/u7agent.db`）へ保存し、再起動後も残ります。スキルはワークスペースの `.agents/skills`（共通）とアプリ同梱の組み込みをファイルとして扱います。

メッセージの送信は即時に返り、エージェントはバックグラウンドで動き続けます（ブラウザを閉じても継続します）。作業用ツール（read / bash / edit / write / grep / find / ls）は、BFF から分離したサンドボックスプロセスで実行します。

![ユーザーがブラウザから操作し、エージェント本体（BFF）がサンドボックスへツール実行を要求する構成図。Web 検索・画像生成・音声生成は BFF 内の組み込みツールとして動き、サンドボックスは作業用ツールとヘッドレスブラウザを実行する。アプリ側とサンドボックスは破線のプロセス境界で分かれ、渡るのは共有トークンだけで、ワークスペースはサンドボックスにだけマウントされる](docs/assets/architecture.webp)

エージェント本体（BFF + pi SDK）が会話と判断を持ち、実際の作業はサンドボックスが行います。LLM の API キーは本体の内側で止まり、サンドボックスへは共有トークンだけを渡します。ポートやマウント先の具体値はデプロイ環境ごとに決まるため、図には含めていません。

設計の全体像は [docs/architecture.md](docs/architecture.md)、変更テーマ別の入口は [docs/README.md](docs/README.md) にあります。

## ローカルで起動する

Node.js 26 と pnpm 10.34.5 を使います。初回だけ `pnpm install` を実行してください。

```bash
pnpm dev   # サンドボックス + BFF + Vite をまとめて起動 → http://localhost:3000
```

サンドボックスは常に別プロセスです。`pnpm dev` が共有トークンを生成してサンドボックスと BFF の両方へ渡します。ローカルで Docker は不要です。停止は Ctrl-C で、3 プロセスまとめて止まります。

`bash` を実行するには、Linux と Landlock ABI 4 以上（カーネル 6.7 以上）が必要です。`bash` は書き込みを作業ディレクトリ・共通スキル・`/tmp`・ホーム配下のキャッシュへ限るため、要件を満たさない環境（macOS、カーネル 6.7 未満など）では実行できません。`pnpm dev` は、エージェントに書き換えられないよう、許可 root の外にある `$HOME/.local/libexec/u7agent` へラッパーを配置します。一時共有に使う `cloudflared` も、サンドボックスの `PATH` に入れない `$HOME/.local/libexec/u7agent-bff` へ配置します（取得に失敗しても `pnpm dev` は続行し、一時共有だけが使えません）。

- 作業領域は既定でこのディレクトリです。変えるときは `PI_APP_CWD=/path/to/project pnpm dev` を使います（会話の作業フォルダと共通スキルの起点になります）
- APIキーは起動後に 設定 → モデル から登録できます。アプリのデータベースに保存され、再起動後も使われます。`~/.pi/agent/auth.json` があれば不要です

## 機能

### 会話と作業フォルダ

- **セッションの作業ディレクトリ**: 会話ごとに専用のフォルダを作ります。既定スペースでは `<workspace root>/.u7agent/sessions/<id>` です（[docs/working-directory.md](docs/working-directory.md)）
- **会話の引き継ぎ**: 会話の行の ⋯ から、同じ会話のままエージェントや会話スペースを代えて続けられます。履歴は破棄し、タイトル・ピン・通知は維持します（[docs/run-lifecycle.md](docs/run-lifecycle.md#引き継ぎと復旧) / [docs/api-session-state.md](docs/api-session-state.md#post-apisessionsidmove)）
- **引き継ぎのメモ**: 要点を作業フォルダ直下の `HANDOFF.md` に書き出せます。引き継ぎ直後の入力欄にはチップが出て、必要なときだけ参照させられます（[docs/run-lifecycle.md](docs/run-lifecycle.md#引き継ぎと復旧)）
- **スキル**: ファイルスキル（`.agents/skills`）と組み込みスキルの 2 種類があり、入力欄から `/skill:<name>` で展開します（PC では `/` で候補を表示）（[docs/persistence.md](docs/persistence.md#スキルの扱い) / [docs/api-catalog.md](docs/api-catalog.md#ファイルスキルagentsskills)）
- **通知（Discord / Web 通知）**: 会話ごとのトグルが On のとき、応答の先頭 200 文字を送ります。送信先は設定 → 通知で選び、片方だけでも両方でも使えます。Web 通知は端末ごとに有効にし、HTTPS（または localhost）が必要です。iPhone / iPad ではホーム画面に追加してから有効にします。応答が返らない質問・承認待ちでも、設定 → 通知の「質問・承認の通知」を On にしていれば、用件の種類と会話のリンクが届きます。会話の通知が Off の場合は本文なし、On の場合はタイトルと第 1 問も載ります（[docs/notifications.md](docs/notifications.md)）

### ファイルと公開

- **ファイルの持ち出し（ダウンロード）**: 設定 → ファイル と右パネルのツリーの行から保存できます。ファイルは元の名前のまま生バイトで、フォルダは ZIP です。除外規則と上限は [docs/file-actions.md](docs/file-actions.md#ダウンロード) にあります
- **サービス（serve）**: エージェントが起動した Web サーバーを別タブで開けます。トップバーから起動・停止・入れ替えができます（[docs/sandbox.md](docs/sandbox.md#serveサービスの公開と起動停止)）
- **静的コンテンツの共有**: チャット右パネルのディレクトリ行から、作業フォルダの成果物を Cloudflare（workers.dev）へ公開して安定した URL を発行できます。公開した共有物の一覧・更新・停止・削除は 設定 → 共有（`/settings/sharing`）で行います。同じ公開元の共有物があるときは、ダイアログから同じ URL へ更新できます。エージェントに「公開して」と頼むこともでき、そのときは公開する内容を示す承認カードで「公開する」を押すまで公開されません（[docs/static-sharing.md](docs/static-sharing.md)）

### モデルとツール

- **カスタムプロバイダー**: 設定 → モデル（`/settings/models/providers`）から OpenAI 互換の endpoint を登録できます（Ollama / LM Studio / vLLM / llama.cpp など）。1 provider = 1 model で、モデル ID は endpoint の `/models` から選ぶこともできます。定義はアプリ DB に保存され、APIキーは暗号化して保存されます。再起動後も残ります（[docs/model-settings.md](docs/model-settings.md#カスタムプロバイダー)）
- **組み込みツール（Web 検索 / 画像生成 / 音声生成）**: 設定 → Web 検索（`/settings/web-search`）と設定 → コンテンツ生成（`/settings/content`）で有効にすると、モデルから `web_search` / `generate_image` / `generate_speech` を呼べます。生成した画像と音声は作業フォルダへ保存し、チャットでプレビュー・再生できます（[docs/web-search.md](docs/web-search.md) / [docs/image-generation.md](docs/image-generation.md) / [docs/speech-generation.md](docs/speech-generation.md)）
- **ヘッドレスブラウザ**: 固定版の Chromium をサンドボックスへ同梱しています。エージェントは `bash` から `u7agent-browser` で起動中のアプリを開いて、確認・撮影・失敗の収集ができます（[docs/browser.md](docs/browser.md) / 使い方は組み込みスキル `browser`）
- **音声入力**: 入力欄のマイクから話した内容を OpenAI の Realtime で文字起こしし、入力欄へ入れます。設定 → 音声入力（`/settings/voice-input`）でAPIキーを登録するとマイクが出ます。マイク（`getUserMedia`）は **HTTPS か localhost でしか使えない**ため、LAN の別端末からは HTTPS で開いてください（[docs/voice-input.md](docs/voice-input.md)）

## 環境変数

設定できる変数の一覧と説明は [.env.example](.env.example) が正です。`cp .env.example .env` で読み込まれ、`.env` を読むのは BFF だけです。サンドボックス側は [docs/sandbox-api.md](docs/sandbox-api.md)、BFF の待受とオリジンの契約は [docs/api.md](docs/api.md) を参照してください。

- 利用可能なモデル、アプリ既定モデル、プロバイダーAPIキーは、起動後に 設定 → モデル から設定するのが既定です。アプリのデータベースへ保存され、再起動せずにモデル候補へ反映されます。選択の入口は GUI に一本化したため、`PI_MODEL` / `PI_MODELS` / `PI_PROVIDER` は読みません（移行は [docs/model-settings.md](docs/model-settings.md)）
- 作業フォルダごとの環境変数（作業環境 → 環境変数）は GUI から登録します。変数は平文で保存し、エージェントの `bash` とサービスの両方から見えます。シークレットは保存時に暗号化し、サービスの起動時だけ注入します。エージェントの `bash` の env には入りません。APIキー / Webhook URL も同じ master key を使います。値の規則と残存リスクは [docs/secrets.md](docs/secrets.md#作業フォルダの環境変数) にあります
- ポートを変えると、プレビューの `localStorage` の保存領域も別になります。`pnpm dev` をもう 1 つ並行して起動するときは、プレビュー以外のポートも分けてください（[docs/frontend.md](docs/frontend.md#開発フローと配信)）
- 一時共有（Cloudflare Quick Tunnel）の実体 `cloudflared` は、イメージに同梱し、`pnpm dev` が配置します。別のバイナリを使うときは `PI_CLOUDFLARED_PATH` で指します（`PATH` は探さず、エージェントが書ける場所のバイナリは使えません。対象は Linux で、macOS と Windows は使えません）。使うには、外向きに `7844` の TCP / UDP と `api.trycloudflare.com` / `cloudflare-dns.com` の `443` が要ります（[docs/service-tunnel.md](docs/service-tunnel.md)）
- HTTPS で公開するとき（TLS 終端をリバースプロキシに置くとき）は、ブラウザから見たオリジンを `PI_APP_ORIGIN` / `PI_FILE_PREVIEW_ORIGIN` / `PI_PREVIEW_ORIGIN` で渡してください。BFF が見るリクエストの scheme とずれるため、Origin 検査・アプリ CSP・プレビュー / サービスのリンクはこの値を使います（未設定は現行どおり。値の書式は [.env.example](.env.example)）

## セキュリティ

**ログイン認証はありません。インターネットや LAN へ公開しないでください**。

### 待受と公開範囲

- BFF の待受は既定で `127.0.0.1` です。
- プレビュー オリジン（既定 4318）とサービス オリジン（既定 4319）も無認証です。公開するのは信頼できる閉域 LAN に限ります。
- `pnpm dev` の Vite だけは実機確認のため LAN へも待受けます（`0.0.0.0:3000`）。同じ LAN の端末からは、認証なしの GUI と `/api` が開けます。サンドボックスでの `bash` 実行に到達するため、開発用途に限ってください。
- プレビュー オリジンとサービス オリジンは Vite を通さず、ブラウザが直接開きます。LAN / 別端末から使うときは、`HOST=0.0.0.0` に加えてそれらのポートの到達が要ります（WSL2 なら portproxy の追加）。届かないとプレビューは真っ白になります（[docs/frontend.md](docs/frontend.md#開発フローと配信)）

### ツール実行の制限

- ツールはサンドボックスの作業領域でコマンド実行やファイル変更ができます。
- `write` / `edit` はセッションの作業ディレクトリと `<workspace root>/.agents/skills` に限られます。
- `bash` とその子プロセスは Landlock により、作業ディレクトリ・共通スキル・`/tmp`・ホーム配下のキャッシュ・デバイスファイル以外でのファイルの作成・書き込み・削除・rename・truncate が `EACCES` になります。外向きの TCP は接続先ポートが `443` / `8080` / `18000-18099` / `18100-18199` に限られ、それ以外は `EACCES` になります。Linux とカーネル 6.7 以上（ABI 4 以上）が必要で、満たさない環境では `bash` を実行できません。
- Landlock は `chmod` / `chown` / `utime` などの属性変更や読み取りまでは制限できません。信頼できる環境だけで使ってください（[docs/sandbox.md](docs/sandbox.md#残存リスク)）

### キーとシークレット

- LLM の APIキーは BFF が持ち、サンドボックスへは共有トークンしか渡しません。
- 設定 → モデルで登録したキーは、アプリデータの SQLite（`PI_SESSION_STORE/u7agent.db`）へ暗号化して保存します（AEAD）。
- 保存時に暗号化するのは、作業環境 → 環境変数のシークレット、プロバイダー / 画像・音声・BGM / Web 検索の APIキー、Discord の Webhook URL、Web 通知の署名鍵と端末の宛先、Cloudflare の API トークンです（AEAD）。いずれも同じ master key を使います。
- master key は `U7AGENT_SECRET_MASTER_KEY` / `U7AGENT_SECRET_MASTER_KEY_FILE` でアプリ DB とは別経路で管理し、DB と一緒にバックアップしてください。未設定または不正の間は、保存済みのキーを使えません。DB・WAL・バックアップのアクセス権も管理してください（[docs/model-settings.md](docs/model-settings.md#残存リスク)）
- provider メモと種別 = 変数の値は `u7agent.db` へ平文で残るため、「DB 全体が暗号化された」わけではありません。master key を持つ者と稼働中の BFF は復号できるため、鍵の管理と DB のアクセス権の両方が必要です（[docs/secrets.md](docs/secrets.md#アプリ-db-に保存する-apiキーと-webhook-url) / [保証範囲と残存リスク](docs/secrets.md#保証範囲と残存リスク)）
- シークレットはエージェントの `bash` の env に入りません。ただし同一サンドボックス・同一 Unix user でサービスが動くため、`/proc/<pid>/environ` などを読める可能性は残ります。
- ツール出力に現れた既知のキーは、LLM・SSE・ログへ渡す前に `[REDACTED]` へ置換します。
- `pnpm dev` のサンドボックスはホスト上の別プロセスで、BFF と同一ユーザー・同一環境です。親シェルから export した APIキーや、同一ユーザーが読める `~/.pi/agent/auth.json` も見えます。コンテナ分離の設計と残存リスクは [docs/sandbox.md](docs/sandbox.md) を参照してください。

## 配布

main にコードがマージされると、CD が配布イメージを GHCR（`ghcr.io/u7chan/monorepo/u7agent:latest`）へ push します。`docs` だけを変更したマージでは push されません。CD の仕組みは [モノレポのCI/CD](../../docs/about-cicd.md) を参照してください。

## ドキュメント

- [AGENTS.md](AGENTS.md): エージェント向けのルール（Tech Stack・検証・テスト方針・コメント）
- [docs/README.md](docs/README.md): 変更テーマ別の索引（ここから必要なドキュメントだけを辿る）

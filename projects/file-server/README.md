# file-server

Bun + Hono + HTMX で構築されたWebベースのファイルサーバー/マネージャー。
ブラウザ上でファイルのアップロード・作成・閲覧・削除・ディレクトリ作成が行える。
認証を有効化した場合は、ユーザーごとに保存領域を分離できる。

## 機能

- ファイル/ディレクトリのブラウジング（パンくずナビゲーション付き）
- 一覧から直接ダウンロード（ファイルはそのまま、ディレクトリは Zip。ビューアを開く必要なし）
- ファイルアップロード（ボタン / ドラッグ&ドロップ、最大10ファイルまで一括。進捗と結果を画面下に通知）
- ファイルプレビュー・編集（テキスト、画像、動画、PDF ※テキストはブラウザ上で直接編集可能。HTML/XHTML/SVG はソース表示に加えて、新しいタブでサンドボックスプレビューを開ける。Markdown は独自レンダラのプレビューを新しいタブで開ける）
- 巨大ファイルの保護（256 KiB を超えるテキストは先頭 64 KiB だけを表示し、編集・コピーを無効化。全文は別タブ / ダウンロードへ逃がす）
- 表示中ディレクトリ配下の Zip ダウンロード（親ディレクトリのラッパーなし）
- 空ファイル作成
- ファイル/ディレクトリの削除・リネーム・移動（`public/` ⇄ 自分の `private/<username>/` のクロススコープ移動を含む）
- ディレクトリ作成
- **外部公開URL配信 (`GET /public/*`)**: 認証不要で `UPLOAD_DIR/public/` 以下のファイルを直接配信（HTML/XHTML/SVG を含む）。
- **スコープ分離**: `UPLOAD_DIR` を `public/`・`private/` に分割し、ユーザーごとに保存領域を隔離
- HTMXによるページ遷移なしの動的UI更新
- パス検証によるディレクトリトラバーサル防止
- ファビコンと PWA マニフェスト（ホーム画面に追加してアプリとして起動できる。Service Worker は持たず、オフライン動作は非対応）
- オプション認証（ログイン/ログアウト、セッションCookie）
- 認証有効時のロールベース保存領域（`user` は `private/<username>/` 配下のみ、`admin` は全体）

## 技術スタック

| カテゴリ                | 技術                                                                  |
| ----------------------- | --------------------------------------------------------------------- |
| ランタイム              | [Bun](https://bun.sh)                                                 |
| フレームワーク          | [Hono](https://hono.dev)                                              |
| フロントエンド          | [HTMX](https://htmx.org) + [Tailwind CSS](https://tailwindcss.com) v4 |
| バリデーション          | [Zod](https://zod.dev)                                                |
| 言語                    | TypeScript + JSX                                                      |
| リンター/フォーマッター | [Biome](https://biomejs.dev)                                          |

## ディレクトリ構成

### UPLOAD_DIR のレイアウト

```
UPLOAD_DIR/
├── public/      # GET /public/* で外部公開されるファイル
└── private/     # ユーザー別プライベートファイル
    ├── alice/
    └── bob/
```

起動時（`createApp()` 実行時）に `public/` と `private/` ディレクトリが自動作成される。

### バーチャルパスと実パスの対応

| バーチャルパス           | 説明                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `` (空)                  | ルート: synthetic `[public, private]` を返す                                       |
| `public/...`             | `UPLOAD_DIR/public/...` に解決                                                     |
| `private/...`            | auth 無効: `UPLOAD_DIR/private/...` に解決 / auth 有効: ロールに応じてスコープ制限 |
| `private/<username>/...` | 当該ユーザーのみアクセス可（admin は全ユーザーにアクセス可）                       |

### プロジェクト構成

```
src/
├── index.tsx              # エントリーポイント
├── app.ts                 # createApp() ファクトリ
├── types.ts               # 型定義
├── assets/                # ファビコン・PWAアイコン・マニフェスト
├── api/
│   └── handlers.tsx       # APIリクエストハンドラー
├── middleware/
│   └── auth.ts            # 認証ミドルウェア
├── routes/
│   ├── api.ts             # REST APIルート定義
│   ├── assets.ts          # ファビコン・PWAアイコン・マニフェスト配信ルート
│   ├── auth.tsx           # ログイン/ログアウトルート
│   ├── browse.tsx         # ディレクトリブラウズルート
│   ├── file.tsx           # ファイル表示/ダウンロードルート
│   └── public.tsx         # 外部公開ファイル配信ルート
├── components/
│   ├── PageShell.tsx      # HTMLシェルレイアウト
│   ├── FileList.tsx       # ファイル一覧コンポーネント
│   ├── file-viewer/       # ファイルタイプ別ビューアー
│   ├── markdown/          # Markdown プレビューの描画とページ
│   └── icons/             # SVGアイコンコンポーネント
└── utils/
    ├── auth.ts            # セッション署名/検証、認証ユーティリティ
    ├── fileListing.ts     # ファイル一覧取得
    ├── fileUtils.ts       # パス検証、ソート
    ├── formatters.ts      # サイズ・日時フォーマット
    ├── markdown/          # 依存なしの Markdown パーサ（blocks / inline）
    ├── pathTraversal.ts   # ディレクトリトラバーサル判定
    ├── requestUtils.tsx   # リクエストユーティリティ
    ├── userConfigCache.ts # ユーザー設定キャッシュ
    └── virtualPath.ts     # バーチャルパス解決・書き込み権限チェック
scripts/
└── hash-password.ts       # パスワードハッシュ生成CLI
tests/
├── helpers/
│   ├── createTestApp.ts   # テスト用アプリファクトリ
│   └── auth.ts            # テスト用セッション生成
├── auth.test.ts           # 認証・ユーザー分離テスト
├── read.test.ts           # ファイル閲覧テスト
├── upload.test.ts         # アップロードテスト
├── delete.test.ts         # 削除テスト
├── create-file.test.ts    # 空ファイル作成テスト
├── mkdir.test.ts          # ディレクトリ作成テスト
├── rename.test.ts         # リネームテスト
├── update.test.ts         # ファイル更新テスト
├── file-preview.test.ts   # HTML/XHTML/SVG と Markdown のプレビューテスト
├── markdown.test.tsx      # Markdown レンダラのテスト
├── file-as-directory.test.ts # ファイルをディレクトリとして扱うパスのテスト
├── percent-names.test.ts  # `%` を含む名前とエンコード済みトラバーサルのテスト
└── public-route.test.ts   # 外部公開ルートテスト
```

## APIエンドポイント

### 外部公開配信（認証不要）

| メソッド | パス        | 説明                                                               |
| -------- | ----------- | ------------------------------------------------------------------ |
| GET      | `/public/*` | `UPLOAD_DIR/public/` のファイルを直接配信（HTML/XHTML/SVG を含む） |

### ファイルビューアにおける HTML/XHTML/SVG の挙動

| スコープ   | ソース表示 | レンダリング表示ボタン                                          | ダウンロードボタン |
| ---------- | ---------- | --------------------------------------------------------------- | ------------------ |
| `public/`  | ✓          | ✓ `/public/...` を新しいタブで開く                              | ✓                  |
| `private/` | ✓          | ✓ サンドボックス化された `/file/preview/...` を新しいタブで開く | ✓                  |

- HTML/XHTML/SVG はスコープによらずビューア内ではソース（テキスト）表示する。
- レンダリング表示ボタンは新しいタブで開く。`public/` は実際の配信 URL（`/public/...`）、`private/` は `GET /file/preview/...` を経由する。
- `/file/preview/...` は `Content-Security-Policy: sandbox allow-scripts`（`allow-same-origin` なし）を付与し、不透明オリジンで文書を実行する。これにより私的コンテンツがアプリのオリジン権限（セッション Cookie を使った API 呼び出しなど）を持てない。
- プレビュー内のスクリプトは動作するが、CORS が必要な読み込み（fetch、ES モジュール、Web フォント）と Cookie/ストレージへのアクセスは遮断される。
- パスは仮想パスをそのまま URL セグメントに使う（`/file/preview/private/<username>/page.html`）ため、相対 URL のアセットも同じルートで解決される。

### ファイルビューアにおける Markdown の挙動

| スコープ   | ソース表示 / 編集 | プレビューボタン                         | ダウンロードボタン |
| ---------- | ----------------- | ---------------------------------------- | ------------------ |
| `public/`  | ✓                 | ✓ `/file/preview/...` を新しいタブで開く | ✓                  |
| `private/` | ✓                 | ✓ `/file/preview/...` を新しいタブで開く | ✓                  |

- 対象は `text/markdown` / `text/x-markdown` と、拡張子 `.md` / `.markdown` / `.mdown` / `.mkd` / `.mkdn`。
- ビューア内は従来どおりソース（テキスト）表示で、そのまま編集できる。プレビューは新しいタブで開く。
- プレビューは依存ライブラリを使わない独自レンダラ（`src/utils/markdown/` + `src/components/markdown/`）が HTML を組み立てる。見出し・段落・強調・コード・リスト・引用・表・区切り線・リンク・画像に対応する。
- 本文由来のテキストはすべてエスケープする。Markdown 中の生 HTML は実行も描画もせず、そのまま文字として表示する。
- URL は相対パスと `http` / `https` / `mailto` のみ許可する。画像は同一オリジン（相対パス）のみで、外部画像や `javascript:` などは記法ごと原文表示に落とす。
- 描画結果は `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` を付けて返す。独自生成の文書なので `sandbox` は付けない（付けると不透明オリジンになり、相対画像の取得に使うセッション Cookie も送れない）。
- プレビュー内の相対リンクは `/file/preview/...` 配下で解決されるため、相対画像はそのまま表示でき、相対リンク先の Markdown も同じレンダラで開く。
- `MARKDOWN_MAX_LENGTH`（200 KiB）を超えるファイルは解析せず、原文表示にフォールバックする。

### REST API（認証必須 ※auth有効時）

| メソッド | パス               | 説明                                                                                |
| -------- | ------------------ | ----------------------------------------------------------------------------------- |
| GET      | `/api/*`           | バーチャルパスのファイル/ディレクトリ一覧取得                                       |
| POST     | `/api/upload`      | ファイルアップロード（複数ファイル可、最大10件）                                    |
| POST     | `/api/delete`      | ファイル/ディレクトリ削除                                                           |
| POST     | `/api/file`        | 空ファイル作成                                                                      |
| POST     | `/api/mkdir`       | ディレクトリ作成                                                                    |
| POST     | `/api/rename`      | ファイル/ディレクトリのリネーム                                                     |
| GET      | `/api/move/picker` | 移動先ディレクトリピッカー（HTMX）                                                  |
| POST     | `/api/move`        | ファイル/ディレクトリ移動（`public` ⇄ 自分の `private` のクロススコープ移動を含む） |
| POST     | `/api/update`      | ファイル更新（テキスト編集保存）                                                    |

#### 移動（Move）

`POST /api/move` は `public/` と `private/` をまたぐ移動を、操作者自身の private ホームとの間でのみ許可する。

| 操作者                 | クロススコープ移動で使える private 側                                       |
| ---------------------- | --------------------------------------------------------------------------- |
| `user`                 | `private/<自分のusername>`（ホーム自身またはその配下）                      |
| `admin`                | `private/<自分のusername>`（他ユーザーのホームとの間は `CrossUser` で拒否） |
| auth 無効（anonymous） | `private/` 全体（ユーザー境界がないため）                                   |

- 同一スコープ内の移動は従来どおり。admin の `private/alice` → `private/bob` のようなユーザー間移動も引き続き可能
- `public` / `private` / `private/<username>` の根そのものはクロススコープ移動のソースにできない（`InvalidSource`）
- ピッカー（`GET /api/move/picker`）は許可ルート（例: `public` と `private/<自分のusername>`）を切り替えて移動先を選ぶ。許可ルート外の `dest` はソース側のルートに丸められる
- `public/` と `private/` は同一ファイルシステム上に置くこと。別ボリュームをまたぐ移動は `fs.rename` の `EXDEV` となり `CrossDevice`（501）で失敗する（コピー＋削除のフォールバックは未対応）

### 外部システム連携

他のアプリケーションから file-server を保存先・配信先として利用する場合の契約。連携先の追加に file-server 側の改修は不要で、以下をそのまま使う。

#### 読み出し（公開配信）

| メソッド | パス             | 説明                                                                         |
| -------- | ---------------- | ---------------------------------------------------------------------------- |
| GET      | `/public/<path>` | 認証不要。`UPLOAD_DIR/public/<path>` をそのまま配信（HTML/XHTML/SVG を含む） |

- `Content-Type` は拡張子から推定する（`mime-types`）。未知の拡張子は `application/octet-stream`
- パスは URL セグメントごとに1回だけパーセントエンコードする（`100%.txt` → `/public/100%25.txt`）
- ディレクトリは 404、ディレクトリトラバーサルと、エンコードした区切り文字（`%2f`・`%5c`）や NUL を含むパスは 403
- `Cache-Control` と CORS ヘッダは付与しない。`Range` リクエストには未対応（常に全量を返す）

#### 書き込み

1. `POST /login`（auth 有効時のみ必要）: `username` / `password` / `returnTo` を form で送信する。成功時は `session` Cookie が発行されてリダイレクトし、失敗時は 401 でログイン画面の HTML を返す
2. `POST /api/upload`: multipart で `files`（最大10件）と `path`（バーチャルパス）を送信する
   - `path` が既存ディレクトリ、または末尾が `/` の場合は `path/<ファイル名>`、それ以外は保存先のファイルパスとして扱う
   - 親ディレクトリは自動作成され、同名ファイルは上書きされる
   - レスポンスは `{ success, uploaded: string[], failed: { name, reason }[] }`。`reason` は固定の英語メッセージで、サーバー内部のパスやエラーの原文は含まない（想定外のエラーはサーバーのログに出す）
   - auth 無効時はログイン不要で、API リクエストは匿名（書き込み可）として扱われる

#### ヘルスチェック

| メソッド | パス       | 説明                                                                                   |
| -------- | ---------- | -------------------------------------------------------------------------------------- |
| GET      | `/healthz` | 認証不要。`public/`・`private/` が読み書き実行可能なら `{"status":"ok"}`、不可なら 503 |

#### 名前空間と分離の限界

- 連携先ごとに `public/<namespace>/...` の専用ディレクトリを使う（規約であり、サーバー側では強制しない）
- `public/` は誰でも読み出せ、書き込み権限を持つ資格情報は他連携先のファイルも上書き・削除できる
- 連携先ごとの quota・レート制限・監査ログ、署名付き URL やトークンによる非公開配信は未実装
- auth 有効時、`user` ロールの資格情報でも `public/` には書き込める（ロールで分離されるのは `private/` のみ）

### HTMLルート

| メソッド | パス                                                                                     | 説明                                                                                              |
| -------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| GET      | `/`                                                                                      | ディレクトリブラウズ（メインUI）                                                                  |
| GET      | `/browse`                                                                                | ディレクトリ一覧（HTMX部分更新用）                                                                |
| GET      | `/file`                                                                                  | ファイルビューアー表示                                                                            |
| GET      | `/file/raw`                                                                              | ファイルのプレビュー配信（HTML/XHTML/SVG は 403 ブロック）                                        |
| GET      | `/file/preview/*`                                                                        | HTML/XHTML/SVG のサンドボックスプレビューと Markdown のレンダリングプレビュー（新しいタブで開く） |
| GET      | `/file/download`                                                                         | ファイルをダウンロード（`Content-Disposition: attachment`、全ファイル種別対応）                   |
| GET      | `/file/archive`                                                                          | 表示中ディレクトリ配下を Zip でダウンロード                                                       |
| GET      | `/login`                                                                                 | ログイン画面                                                                                      |
| GET      | `/favicon.ico` `/favicon.svg` `/apple-touch-icon.png` `/icons/*` `/manifest.webmanifest` | ファビコン・PWAアイコン・マニフェスト（認証不要）                                                 |
| POST     | `/login`                                                                                 | ログイン処理                                                                                      |
| POST     | `/logout`                                                                                | ログアウト処理                                                                                    |

## セットアップ

### 必要環境

- [Bun](https://bun.sh) v1.3.10+

### 開発

```bash
# 依存関係のインストール
bun install

# 開発サーバー起動（ホットリロード付き）
bun run dev

# リント
bun run lint

# テスト
bun test

# パスワードハッシュ生成
bun run hash-password 'your-password'
```

### 環境変数

| 変数                     | 説明                                                                                | デフォルト |
| ------------------------ | ----------------------------------------------------------------------------------- | ---------- |
| `UPLOAD_DIR`             | ファイル保存ルートディレクトリ                                                      | `./tmp`    |
| `AUTH_DIR`               | 認証メタデータ保存ディレクトリ。設定時に認証有効                                    | 未設定     |
| `INITIAL_ADMIN_PASSWORD` | 初回 bootstrap 時のみ使う `admin` パスワード。既存の有効な `admin` がいる場合は無視 | 未設定     |

`AUTH_DIR` を設定すると、初回起動時に次の2ファイルが自動作成される。

```text
AUTH_DIR/
├── users.json
└── session-secret
```

- `users.json`: ユーザー定義。存在しない、空、または空配列なら `admin` ユーザーを bootstrap する
- `session-secret`: セッション署名鍵。再起動後も同じ値が再利用される
- `INITIAL_ADMIN_PASSWORD`: `users.json` に有効な `admin` がまだ無い初回 bootstrap 時だけ適用される

### `users.json` 例

```json
[
  {
    "username": "alice",
    "passwordHash": "$2b$10$...",
    "role": "user"
  },
  {
    "username": "admin",
    "passwordHash": "$2b$10$...",
    "role": "admin"
  }
]
```

`role` は必須で、`"user"` または `"admin"` のみ指定できる。不正な値は設定エラーとして扱われる。
`public` と `private` はシステム予約語のため、ユーザー名に使用できない。
`SESSION_SECRET` と `USERS_FILE` は廃止されており、設定すると起動エラーになる。

### 開発時にユーザー認証を有効化する手順

1. `.env` を作成して `AUTH_DIR` を設定する。

```bash
cp .env.example .env
# .env を編集して AUTH_DIR と必要なら INITIAL_ADMIN_PASSWORD を設定
```

2. 開発サーバーを起動する。

```bash
bun run dev
```

3. 初回起動後、`AUTH_DIR/users.json` と `AUTH_DIR/session-secret` が作成される。
4. 追加ユーザーを手で投入したい場合は、パスワードハッシュを生成して `AUTH_DIR/users.json` を編集する。

```bash
bun run hash-password 'alice-password'
```

```json
[
  {
    "username": "alice",
    "passwordHash": "$2b$10$...",
    "role": "user"
  }
]
```

認証時のパスとスコープの対応:

- `role: "user"`: `private/<username>/` のみアクセス可
- `role: "admin"`: 全スコープにアクセス可

`bun run` 実行時は Bun が `.env` を自動で読み込む。

### `AUTH_DIR` の永続化

- 認証を継続利用する場合、`AUTH_DIR` は永続化ストレージに置く
- `users.json` を更新すると次回リクエストから再読込される
- `session-secret` を失うか差し替えると既存セッションはすべて失効する

このリポジトリには `compose.yaml` のサンプルが含まれており、`AUTH_DIR` と `UPLOAD_DIR` を別々の named volume に永続化する。

```bash
docker compose up -d --build
```

停止時:

```bash
docker compose down
```

## 破壊的変更とマイグレーション

### v0.x → 現在（Issue #806）

`UPLOAD_DIR` のレイアウトが変更された。既存のデータを移行するには以下を実行する:

```bash
# 旧レイアウト: UPLOAD_DIR/<username>/
# 新レイアウト: UPLOAD_DIR/private/<username>/

mkdir -p UPLOAD_DIR/private
for dir in UPLOAD_DIR/*/; do
  username=$(basename "$dir")
  if [ "$username" != "public" ] && [ "$username" != "private" ]; then
    mv "$dir" "UPLOAD_DIR/private/$username"
  fi
done
```

APIパスも変更されている:

| 旧パス                            | 新パス                                    |
| --------------------------------- | ----------------------------------------- |
| `GET /api/` (一般ユーザー)        | `GET /api/private/<username>/`            |
| `GET /api/` (admin)               | `GET /api/private/`                       |
| アップロード `path: "<username>"` | アップロード `path: "private/<username>"` |
| アーカイブ `?path=<username>`     | アーカイブ `?path=private/<username>`     |

## Docker

現在のランタイムイメージでは `zip` コマンドをインストールしており、`/file/archive` はその `zip` コマンドを使って表示中ディレクトリ配下の子要素だけをアーカイブする。

同梱の `compose.yaml` を使う場合は、次のコマンドで起動できる。

```bash
docker compose up -d --build
```

### Dockerfileの構成（マルチステージ）

1. **base** - Node 26 Alpine + Bun
2. **test** - lint + テスト実行
3. **builder** - 本番依存関係のインストール
4. **final** - 本番イメージ（非rootユーザー実行、ポート3000）

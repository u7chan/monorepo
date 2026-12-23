# browser-flow

決めた流れに沿ってブラウザーを動かし、ページから値を取得する個人向けの実験アプリ。

ログインが要らないページは画面からフローを作れる。ログインが要るページは YAML を書く。2 段階認証と CAPTCHA には対応しない。使う前に、対象サイトの規約で自動アクセスが禁止されていないかを確かめる。

## 準備

```bash
bun install
npx playwright install --only-shell chromium
```

## 試す

```bash
bun run demo
```

http://127.0.0.1:3000 を開き、好きな 6 桁の PIN を登録する。PIN と、画面で追加・削除したフローは、起動するたびに元に戻る。同梱のダミーサイト（ポート 3001）にログインし、成功と失敗の両方を確かめられる。

## 使う

1. `bun run start` で起動し、最初に開いた画面で 6 桁の PIN を 2 回入力して登録する
2. 「追加」を押し、ページの URL を開いて、写真から欲しい値を選んで保存する
3. 「実行」を押す

「実行ログ」には、開いたページの応答と、値を取り出した要素の HTML が残る。値がページから取れたものかを、ここで確かめられる。

画面で選んだ値は、要素の ID かクラス、なければ並び順で探す。サイトの作りが変わって取れなくなったら、削除して作り直す。

### ログインが要るページ

1. `~/.config/browser-flow/flows/` に YAML を置く。実サイト用のフローはリポジトリに入れない
2. YAML に書いた名前の環境変数に、ID とパスワードを設定する（このフォルダーの `.env` でもよい。Git の対象外）

YAML は画面を開くたびに読み直すので、書き換えても再起動は要らない。環境変数を変えたときは再起動する。

### PIN

ログインは 30 日間有効。間違えると、次の入力を 5 秒間受け付けない。忘れたときや変えるときは `bun run clear-pin` を実行し、画面から登録し直す（全端末のログインが無効になる）。

**最初に登録した人の PIN が、全員共通の PIN になる。** 起動したら、すぐに登録する。

### フローの書き方

```yaml
id: example-mypage
name: MyPage のポイント
description: 会員ページから現在のポイントを取得する
baseUrl: https://example.com
steps:
  - goto: /login
  - fill: { label: ID, secret: EXAMPLE_ID }
  - fill: { label: パスワード, secret: EXAMPLE_PASSWORD }
  - click: { role: button, name: ログイン }
  - waitForUrl: /mypage
  - extract:
      ポイント: { css: .point-value, type: number }
```

| 命令         | 内容                                                                        |
| ------------ | --------------------------------------------------------------------------- |
| `goto`       | `baseUrl` の中のパスを開く                                                  |
| `fill`       | `secret` に書いた環境変数の値を入力する                                     |
| `click`      | 要素を押す                                                                  |
| `waitForUrl` | そのパスに移るのを待つ（`?` 以降は見ない）                                  |
| `extract`    | 要素の文字を取得する。`type: number` なら `12,480 pt` を `12480` として読む |

`description` は省ける。要素は `label`、`role`（`name` を添えられる）、`text`、`css` のどれか 1 つで指定する。`css` 以外は完全一致。各ステップは 15 秒で打ち切り、失敗しても再試行しない。

`type: number` は、`▲1,200` や `△300` のように負の数か増減の印かを区別できないものを、値にせず失敗させる。

### 環境変数

| 名前                     | 既定値                         |
| ------------------------ | ------------------------------ |
| `HOST`                   | `127.0.0.1`                    |
| `PORT`                   | `3000`                         |
| `BROWSER_FLOW_FLOWS_DIR` | `~/.config/browser-flow/flows` |
| `BROWSER_FLOW_DATA_DIR`  | `~/.local/state/browser-flow`  |

### Docker

`main` に入ると CD が `ghcr.io/u7chan/monorepo/browser-flow` を push する。フローは `/app/flows`、結果は `/app/data` にマウントする。コンテナの中では `0.0.0.0` で待ち受けるので、ポートをそのまま公開せず、下の注意を読んでから置く。

PIN を消すときは、コンテナの中で実行する（`browser-flow` はコンテナ名）。

```bash
docker exec browser-flow bun src/server/auth/clear-pin.ts
```

## 注意

- HTTP では PIN と Cookie が暗号化されない。`HOST=0.0.0.0` にするときは、HTTPS の入口を手前に置くか、信頼できるネットワークだけで使う
- 取得した値、実行ログ、失敗時の画面は、暗号化せずに保存する。入力欄は塗りつぶすが、ページに表示された個人情報は写る
- 入力した値は、取得した文字列、実行ログ、エラーの中では `***` に置き換える
- PIN を知っている人は、サーバーから届くページなら、社内や家庭内のものも開ける
- シークレットは `baseUrl` と同じオリジンのページでだけ入力する

## 開発

```bash
bun run dev    # 画面のビルドとサーバーを監視つきで動かす
bun run check  # 整形、lint、型、テスト
```

| Path                                    | 役割                                  |
| --------------------------------------- | ------------------------------------- |
| `src/server/auth/`                      | PIN とログイン                        |
| `src/server/flows/`                     | YAML の読み込み、検証、保存           |
| `src/server/pages/`                     | 写真と、選べる文字の一覧を作る        |
| `src/server/runs/`                      | 実行と結果の保存。HTTP には依存しない |
| `src/client/flows/`、`src/client/runs/` | 一覧と実行結果の表示                  |
| `src/client/editor/`                    | フローを追加する画面                  |
| `src/client/ui/`                        | 共通の部品                            |
| `demo/`                                 | ダミーサイトとフローの例              |

CSS は部品ごとに 1 ファイルとし、`@layer` と `@scope` で影響範囲を閉じる。

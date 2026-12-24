# AGENTS.md

モノレポの `projects/cost-master`。リポジトリ共通の規約は [ルートの AGENTS.md](../../AGENTS.md) を参照する。

コンテンツ生成モデルの価格と「一覧に出す / 出さない」の判断を返すサービス。自宅 LAN または VPN の内側で
動かし、u7agent の [カタログ更新] と openrouter-content-mcp の設定画面から読む。読み取りの API と、判断とメモを 1 行だけ変える更新、
マスタを置き換えるアップロードを持ち、DB と認証は持たない。

## Tech Stack

- Bun 1.4（runtime / package manager / bundler / test）
- TypeScript（strict）+ Preact 11（client）
- Hono（BFF）
- 素の CSS（`--cm-` 接頭辞の CSS 変数。値と使い分けは [DESIGN.md](DESIGN.md)）
- oxlint / oxfmt / tsc / bun:test

## 構成

- `src/server.ts` が `Bun.serve` の入口。`index.html` の HTML import を `/` に、`src/server/static.ts` の favicon・manifest・アイコンを固定ルートに、それ以外を Hono に渡す。マスタの置き場（`MASTER_DIR`）を用意して `master-store` を組み立てる。
- `src/server/app.ts` が API の Hono app。`/api/models` / `/api/health`（読み取り）、`/api/master/:kind`（ダウンロード / アップロード）、`/api/judgments`（1 行だけの更新）を持つ。状態は依存として注入し、テストは `app.request()` で叩く。書き込みは same-origin だけ通し、認証は持たない（LAN / VPN の内側という前提を変えない）。
- `src/server/master.ts` がマスタの検証・正規化・応答の組み立て。純関数だけを置く。壊れた行は落とし、どちらかのファイルが読めないときは 503 に倒す（空の一覧を返して価格と判断を消さない）。1 行の更新計画（`planJudgment`）もここに置く。
- `src/server/master-store.ts` が `MASTER_DIR` の読み書き。起動時に volume にマスタが 1 つも無ければ image 同梱の初期値をコピーし（片方だけあるときはコピーしない）、リクエストごとに mtime を見て読み直す（再起動なしで反映）。読めないときは理由（`failure`）と落とした行数を持たせ、`/api/health` に出す（ログを見なくても原因に辿り着けるようにする）。置き換えは 1 行でも不正なら全体を拒否し、tmp + rename で置き換えて直前の内容を `.bak` に残す。
- `src/server/generate.ts` が価格の取り込み。上流の取得も同じ関数に閉じ、`fetch` を注入できる。失敗したモデルは前回の行を残し、`endpoints: []` は価格なしを確定する。上流の応答本文はログにもファイルにも出さない。**サーバーは上流へ出ない**（取り込みは手元で実行し、結果をアップロードする）。
- `src/shared/contract.ts` が応答の型の正。u7agent 側の DTO とは別で、`billable` はここまで。
- `src/shared/format.ts` が単価と鮮度の整形。client とスクリプトの出力で共有する。

## マスタの 2 ファイル

| ファイル | 由来 | 触り方 |
| --- | --- | --- |
| `src/server/data/prices.json` | endpoints API から機械生成 | 手で編集しない（`bun run generate`） |
| `src/server/data/enabled.json` | 人の判断とメモ | 画面のスイッチと [メモ]（復旧は API。README の「enabled.json の復旧」） |

由来を混ぜないのは、生成が人の判断を上書きしないようにするため。判断が無いモデルは `enabled: true`。

## マスタを読めないとき

読めないときは `/api/models` が 503 に倒れ、`/api/health` が理由を `failure` で返す（中身は含めない）。
画面も同じ理由を固定文言で出す。ログを見なくても次に何を直すかが分かるようにしてある。

| `failure` | 意味 | 直し方 |
| --- | --- | --- |
| `prices-missing` / `enabled-missing` | 置き場（`MASTER_DIR`）にファイルが無い | 置き場を確かめ、ファイルを置く |
| `prices-unreadable` / `enabled-unreadable` | JSON が壊れている / トップレベルがこの版の形と違う | `prices.json` は生成し直してアップロード、`enabled.json` は API で復旧する |
| `prices-no-usable-rows` | `prices.json` の行が 1 つも読めない（旧語彙のままなど） | 新しい `prices.json` をアップロードする |

### 語彙（スキーマ）が変わるリリース

マスタの形を変える版（行に `kind` を足したときなど）は、**アップロードを先、デプロイを後**にする。
旧版は知らないキーを無視するので、先にアップロードしても読める。逆順にすると、旧形式のファイルは
全行が落ちて `prices-no-usable-rows` の 503 が続く（データは消えない）。手順の詳細は
[README.md](README.md#語彙スキーマが変わるリリース) にある。

## アーキテクチャの決定

設計判断は `docs/adr/` に従う。ADR に書くのは、コードから読み取れず、崩すと影響が広い判断だけにする。

- 書く: 技術スタックと開発ツール、u7agent と OpenRouter との境界と通信、外部仕様の前提、公開範囲とセキュリティ、依存と永続化の方針
- 書かない: API の形、UI の見た目と挙動、機能ごとの仕様。API と画面の正は README / AGENTS とし、ADR には判断と前提だけを書く（同じ規則を写さない）。コミット・テスト・コードコメントにも書く

ファイルは `docs/adr/` 配下の `<topic>.md`（小文字 kebab-case）で、番号を振らない。同じ論点は同じファイルにまとめる。判断が変わったら、そのファイルを現在の判断に書き換える。やめた判断はファイルごと消す（経緯は git に残る）。コードやドキュメントからは docs/adr/ 配下のトピック名のパスで参照し、番号で参照しない。

- `accepted`: 現在有効。実装はこれに従う
- `proposed`: 検討中。前提にしない

Accepted ADR とタスクが衝突する場合は、迂回実装で無理に両立させない。作業を止めて衝突を報告し、タスクと ADR のどちらを見直すか判断を仰ぐ。

## 検証

`bun run check`（lint → fmt:check → typecheck → test → docs:check）を実行する。
Docker は `docker build --target test -t cost-master-test ./projects/cost-master`、ライセンスはリポジトリ root から `./scripts/check-licenses --target projects/cost-master`。

- `docs:check` は README / AGENTS.md / DESIGN.md / docs の相対リンクとリポジトリ内パスを実ファイルと突き合わせる。
- 環境変数を足したら [.env.example](.env.example) と README の表を同じ PR で直す。コードが読まない変数を先に書かない。

## テスト方針

ユーザーから見た振る舞いが同じなら、実装方法を変えてもテストが通る形にする。

- マスタの検証・マージ・応答の組み立ては純関数として、落とす行と既定値を固定する。1 行の更新（`planJudgment`）は、行の追加・反転・`note` の変更と保持・no-op を固定する。
- 置き場（seed のコピー・mtime での読み直し・`.bak`・不正入力の拒否）と、書き込み API（same-origin / 上限 / 反映 / no-op で書かないこと）を一時ディレクトリと `app.request()` で固定する。
- 取り込みは `fetch` を差し替え、上流の形の変化（出力以外・未知 unit・空 pricing・空 endpoints・失敗）を固定する。ネットワークは叩かない。
- API は `app.request()` で status・body・ヘッダーを固定する。
- 純関数（整形、グループ化、環境変数の検証）を自動テストする。DOM テストは書かず、見た目はブラウザで確認する。

## コメント

長い設計論は [docs/adr/](docs/adr) へ移し、コメントは 1〜2 行に収める。何を書くかは [ルートの AGENTS.md](../../AGENTS.md) に従う（コードは `How`、コードコメントは `Why not`、テストは `What`）。Issue / PR 番号はコメントに残さない。

## docs

- [README.md](README.md) — 起動方法、API、マスタのメンテ、Docker、セキュリティの前提
- [DESIGN.md](DESIGN.md) — 画面の色・文字・部品・動きの正。`src/client/styles.css` を変えたら同じ PR で直す
- [docs/adr/service-boundary.md](docs/adr/service-boundary.md) — u7agent から独立させ、更新を 2 経路に絞って公開する理由
- [docs/adr/master-files.md](docs/adr/master-files.md) — マスタ 2 ファイル、volume と seed、置き換えの契約、503 と行単位の倒し方
- [docs/adr/judgments.md](docs/adr/judgments.md) — `enabled` の既定と、1 行だけ変える更新
- [docs/adr/pricing-sources.md](docs/adr/pricing-sources.md) — 最大単価、通貨、画像と音声の請求単位の読み方

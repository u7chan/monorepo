# Dependabot 運用ガイド

このリポジトリでは、Dependabot のバージョン更新を使い、一部プロジェクトの依存パッケージと GitHub Actions の更新 PR を自動作成します。
対象プロジェクトと更新条件の正本は [`.github/dependabot.yml`](../.github/dependabot.yml) です。対象一覧を確認するときは、ドキュメントではなく設定ファイルを参照してください。

## 現在の運用方針

`updates` の各エントリは、次の方針にそろえています。

| 項目 | 方針 |
| --- | --- |
| 更新対象 | Bun、pnpm、uv、Docker（ベースイメージ）、GitHub Actions |
| 更新頻度 | 週次 |
| 同時に開く PR | エントリごとに `1` 件（パッケージと Docker の両方を登録したプロジェクトでは最大 `2` 件） |
| minor / patch 更新 | エントリ単位で一つの PR にまとめる |
| major 更新 | 依存パッケージごとに個別 PR を作る |
| 自動 rebase | 無効 |

公開レジストリだけを使うプロジェクトには、レジストリの追加設定は不要です。非公開レジストリから取得する場合は、`registries` の設定と認証情報を別途追加します。

## Dependabot PR を確認する

Dependabot PR が作成されたら、次の順に確認します。

1. CI が成功しているか確認する
2. グループ化された PR では、変更が一つのプロジェクトに収まっているか確認する（GitHub Actions の更新では、`.github/workflows/` のワークフローと `actions.lock` だけが変わっているか確認する）
3. major 更新では、依存パッケージごとの個別 PR になっているか確認する
4. 必要な場合は、対象プロジェクトだけをローカルで検証する
5. 問題がなければ、通常の PR と同じ手順でマージする

更新を取り込めない場合は、PR を閉じます。同じ更新を継続して除外する必要がある場合は、理由を確認したうえで `ignore` を設定します。

`rebase-strategy: "disabled"` を設定しているため、他の PR が先にマージされても Dependabot は自動で rebase しません。競合が発生した PR は手動で確認します。

## 対象プロジェクトを追加する

### 1. 対応ファイルを確認する

プロジェクトルートに、対象のパッケージ管理ツールに対応するファイルが必要です。

| パッケージ管理 | 必要なファイル |
| --- | --- |
| Bun | `package.json`、`bun.lock` |
| pnpm | `package.json`、`pnpm-lock.yaml` |
| uv | `pyproject.toml`、`uv.lock` |
| Docker | `Dockerfile`（ベースイメージをバージョンと digest で固定しているもの） |

### 2. `updates` を追加する

`.github/dependabot.yml` の `updates` に、プロジェクト専用のブロックを追加します。`directory` は単一の文字列で指定し、リポジトリルートから始まる絶対パス形式にします。

#### Bun

```yaml
- package-ecosystem: "bun"
  directory: "/projects/your-bun-project"
  schedule:
    interval: "weekly"
  open-pull-requests-limit: 1
  rebase-strategy: "disabled"
  labels:
    - "dependabot-auto-process"
  groups:
    your-bun-project-minor-and-patch:
      applies-to: version-updates
      patterns:
        - "*"
      update-types:
        - "minor"
        - "patch"
```

#### pnpm

Dependabot には pnpm 専用の `package-ecosystem` の値がないため、pnpm を使うプロジェクトでも `package-ecosystem: "npm"` を指定します。対応している pnpm のバージョンは、[GitHub の対応エコシステム一覧](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories)で確認してください。

```yaml
- package-ecosystem: "npm"
  directory: "/projects/your-pnpm-project"
  schedule:
    interval: "weekly"
  open-pull-requests-limit: 1
  rebase-strategy: "disabled"
  labels:
    - "dependabot-auto-process"
  groups:
    your-pnpm-project-minor-and-patch:
      applies-to: version-updates
      patterns:
        - "*"
      update-types:
        - "minor"
        - "patch"
```

#### uv

```yaml
- package-ecosystem: "uv"
  directory: "/projects/your-uv-project"
  schedule:
    interval: "weekly"
  open-pull-requests-limit: 1
  rebase-strategy: "disabled"
  labels:
    - "dependabot-auto-process"
  groups:
    your-uv-project-minor-and-patch:
      applies-to: version-updates
      patterns:
        - "*"
      update-types:
        - "minor"
        - "patch"
```

#### Docker

Docker のエントリはロックファイルから判定できないため、自動メンテナンスの対象外として手で追加します。同じディレクトリに `npm` などのエントリがあっても問題なく、`directory` は共通で構いません。他のエントリと区別できるよう、グループ名にはプロジェクト名の後ろに `-docker` を付けます。

```yaml
- package-ecosystem: "docker"
  directory: "/projects/your-docker-project"
  schedule:
    interval: "weekly"
  open-pull-requests-limit: 1
  rebase-strategy: "disabled"
  labels:
    - "dependabot-auto-process"
  groups:
    your-docker-project-docker-minor-and-patch:
      applies-to: version-updates
      patterns:
        - "*"
      update-types:
        - "minor"
        - "patch"
```

Dependabot が digest を更新できるのは、`Dockerfile` 側で既に digest を固定している場合だけです。`FROM image:tag` のままだとタグの更新だけが対象になるため、ベースイメージはバージョンと digest の両方で固定します。`FROM` 行を持たない Claude Code CLI は Dependabot の対象外で、[専用のワークフロー](./about-cicd.md#claude-code-cli-の更新確認)が更新を確認します。

### 3. 設定を確認する

- `package-ecosystem` が実際のパッケージ管理ツールと一致している
- `directory` がマニフェストとロックファイルのあるディレクトリを指している
- グループ名が `{project}-minor-and-patch` 形式（Docker は `{project}-docker-minor-and-patch`）になっている
- `update-types` に `major` を含めていない
- 既存プロジェクトの `updates` と重複していない
- マージ後、GitHub 上に Dependabot の設定エラーが表示されていない

## 設定を調整する

### 更新頻度を変える

このリポジトリでは `weekly` を使用しています。`schedule.interval` で指定できる値は次のとおりです。

- `daily`
- `weekly`
- `monthly`
- `quarterly`
- `semiannually`
- `yearly`
- `cron`

```yaml
schedule:
  interval: "weekly"
```

`cron` を指定する場合は、同じ `schedule` ブロックに `cronjob` が必要です。

```yaml
schedule:
  interval: "cron"
  cronjob: "0 9 * * *"
```

各値の実行タイミングと追加オプションは、[GitHub の公式リファレンス](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)を確認してください。

### 同時に開く PR を制限する

`open-pull-requests-limit` は、一つの `updates` ブロックが同時に開くバージョン更新 PR の上限です。現在はすべてのエントリで `1` を指定しています。

```yaml
open-pull-requests-limit: 1
```

### minor / patch 更新をまとめる

同じプロジェクトのロックファイルを複数の PR が同時に変更しないよう、`groups` で minor / patch 更新をまとめます。major 更新はグループに含めません。

```yaml
groups:
  your-project-minor-and-patch:
    applies-to: version-updates
    patterns:
      - "*"
    update-types:
      - "minor"
      - "patch"
```

### 自動 rebase を無効にする

```yaml
rebase-strategy: "disabled"
```

自動 rebase を無効にすると、依存更新による CI の再実行を抑えられる一方、古くなった PR の競合は手動で解消する必要があります。

### 特定の依存パッケージを除外する

```yaml
ignore:
  - dependency-name: "example-package"
```

現在は pi SDK（`@earendil-works/pi-*`）を除外しています。minor 更新でも破壊的変更が入るため、移行作業を含む専用の PR で手動更新します。

### PR にラベルを付ける

```yaml
labels:
  - "dependabot-auto-process"
```

`dependabot-auto-process` は一括処理の候補を選ぶためのラベルです。ラベルだけで信頼性を判断せず、PR の作成者、base、head、CI などを別途確認します。なお、設定を変更しても既存の Dependabot PR には遡及適用されません。

## PR が作成されないとき

1. 対象プロジェクトが `.github/dependabot.yml` に登録されているか確認する
2. `directory` とマニフェストの配置が一致しているか確認する
3. 対応するロックファイルが存在するか確認する
4. GitHub 上に Dependabot の設定エラーがないか確認する
5. リポジトリの Dependency Graph が有効か確認する
6. 非公開レジストリを使っている場合は、`registries` と認証情報を確認する

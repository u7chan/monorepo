# Get Changed Directories Action

このアクションは、最新のコミットで変更されたディレクトリの一覧を取得します。

## 概要

- Gitの差分を使用して変更されたファイルを検出
- ファイルの移動は、移動元と移動先の両方を変更として扱う
- 対象ディレクトリ（`projects/`）配下の変更のみを抽出
- 重複を除去してユニークなディレクトリリストを生成

## 入力パラメータ

| パラメータ | 説明 | 必須 | デフォルト値 |
|-----------|------|------|-------------|
| `old-ref` | 比較する古い側の ref | No | 空（PR は `refs/remotes/origin/$GITHUB_BASE_REF`、それ以外は `HEAD~1`） |
| `new-ref` | 比較する新しい側の ref | No | 空（`HEAD`） |

push イベントの CD では、`old-ref` に `resolve-push-base.sh` が決めた commit、`new-ref` に `github.event.after` を渡します。CD は最新 `main` を checkout してビルドするため、checkout した `HEAD` ではなく push の差分を検出する必要があります。

`resolve-push-base.sh` は、直前の CD が成功していれば `github.event.before` を、失敗やキャンセルなら最後に成功した CD の commit を返します。失敗した push で更新できなかったプロジェクトを、次の push で拾うためです。

`old-ref` を指定した場合は、両端の差分に加えて、範囲内の各コミット（マージコミットは最初の親との差分）の変更も含めます。失敗した CD が一部のプロジェクトだけを配布したあと、その変更を取り消しても、取り消した版を配布し直すためです。

## 出力

| 出力 | 説明 |
|------|------|
| `changed_dirs.txt` | 変更されたディレクトリのリスト（ファイル出力） |

## 使用例

### GitHub Actions ワークフロー内での使用

```yaml
- name: Get Changed Directories
  uses: ./.github/actions/get-changed-directories
  with:
    old-ref: ${{ github.event.before }}
    new-ref: ${{ github.event.after }}

- name: Use the result
  run: |
    echo "Changed directories:"
    cat changed_dirs.txt
```

### 他のアクションとの連携

```yaml
- name: Get Changed Directories
  uses: ./.github/actions/get-changed-directories

- name: Get Changed Projects
  uses: ./.github/actions/get-changed-projects

- name: Build Docker Images
  uses: ./.github/actions/build-docker-images
  with:
    stage: production
```

## 前提条件

1. Gitリポジトリ内で実行されること
2. 比較対象となるコミットが存在すること

## ローカルテスト

### 基本的なテスト

```bash
cd .github/actions/get-changed-directories
./test-diff-detection.sh
```

このテストは一時 git リポジトリを作成し、複数コミットの push、リネーム、プロジェクトをまたぐ移動、日本語のパス、ref 解決失敗、プルリクエスト経路、引数省略時の比較を検証します。

```bash
./test-push-base.sh
```

このテストは CD の実行一覧の例を渡し、push の CD の比較元を検証します。

### リポジトリの差分を使うテスト

```bash
cd .github/actions/get-changed-directories
./test-local.sh
```

### 手動テスト

```bash
cd .github/actions/get-changed-directories

# スクリプトを直接実行
./get-changed-dirs.sh

# 結果を確認
echo "Changed directories:"
cat changed_dirs.txt

# クリーンアップ
rm changed_dirs.txt
```

### 特定のコミット範囲でのテスト

```bash
# 環境変数を設定してプルリクエストをシミュレート
export GITHUB_BASE_REF="main"
./get-changed-dirs.sh

# または、スクリプトを直接編集して異なるベースリファレンスを指定
```

## ファイル構成

```
.github/actions/get-changed-directories/
├── action.yml                # アクション定義
├── get-changed-dirs.sh       # メインスクリプト
├── resolve-push-base.sh      # push の CD の比較元を決めるスクリプト
├── test-local.sh             # 現在のリポジトリで実行するテスト
├── test-diff-detection.sh    # 変更検出のテスト
├── test-push-base.sh         # push の CD の比較元のテスト
└── README.md                 # このファイル
```

## 動作仕様

### 比較対象の決定

1. **引数で ref を指定した場合**
   - `$1` を新しい側、`$2` を古い側として比較する
   - 新しい側を省略した場合は `HEAD`

2. **プルリクエストの場合** (`GITHUB_BASE_REF` が設定されている場合)
   - ベースブランチ（例：`main`）との比較
   - 比較対象：`refs/remotes/origin/$GITHUB_BASE_REF`

3. **プッシュイベントの場合** (`GITHUB_BASE_REF` が未設定の場合)
   - 前のコミットとの比較
   - 比較対象：`HEAD~1`

### ファイル変更の検出

1. **変更ファイルの取得**
   - `git diff --no-renames --name-only` で追加、削除、修正されたファイルを取得
   - 移動は「移動元の削除」と「移動先の追加」として扱う
   - `core.quotePath=false` を指定し、日本語のパスをそのまま扱う

2. **対象ディレクトリのフィルタリング**
   - `projects/` ディレクトリ配下のファイルのみを対象
   - 変更ファイルのパスから上方へ辿り、プロジェクトマーカーファイル（`package.json`, `pyproject.toml`, `Dockerfile` など）を含む最寄りのディレクトリをプロジェクトルートとして抽出
   - サブ階層（例：`projects/_labs/tanstack-start-example`）のプロジェクトルートも検出可能

3. **重複除去**
   - `sort -u` で重複するディレクトリを除去

## プロジェクトマーカーファイル

プロジェクトルートを判定するために、以下のマーカーファイルの存在を確認します：

- `package.json`
- `pyproject.toml`
- `Dockerfile`
- `go.mod`
- `Cargo.toml`
- `Makefile`
- `docker-compose.yaml`
- `docker-compose.yml`

マーカーファイルの追加・変更は、スクリプト内の `PROJECT_MARKERS` 配列を編集してください：

```bash
# get-changed-dirs.sh 内
PROJECT_MARKERS=(
  "package.json"
  "pyproject.toml"
  "Dockerfile"
  ...
)
```

## 対象ディレクトリ

現在、以下のディレクトリ配下の変更を検出対象としています：

- `projects/` - 各種プロジェクト

### 対象ディレクトリの変更

スクリプト内の `TARGET_DIRS` 配列を編集することで対象ディレクトリを変更できます：

```bash
# get-changed-dirs.sh 内
TARGET_DIRS=("projects" "新しいディレクトリ")
```

## 移動の扱い

別のプロジェクトへファイルを移すと、移動元のビルドも壊れることがあります。そのため、移動元と移動先の両方を検出します。プロジェクトごと移動した場合、移動前のディレクトリは作業ツリーに存在しないので検出されません。

### 処理例

```
# ファイルの移動: projects/old-name → projects/new-name
# 結果: projects/new-name が変更対象として検出される

# プロジェクトをまたぐ移動: projects/a/shared.ts → projects/b/shared.ts
# 結果: projects/a と projects/b が変更対象として検出される

# 通常の変更: projects/portfolio/src/main.ts
# 結果: projects/portfolio が変更対象として検出される

# サブ階層プロジェクト: projects/_labs/tanstack-start-example/src/a.ts
# 結果: projects/_labs/tanstack-start-example が変更対象として検出される

# サブ階層プロジェクト: projects/_samples/cicd-ci-sample/Dockerfile
# 結果: projects/_samples/cicd-ci-sample が変更対象として検出される

# PoCプロジェクト: projects/poc/backend-sse-chat-poc/Dockerfile
# 結果: projects/poc/backend-sse-chat-poc が変更対象として検出される
# （ただし get-changed-projects で Docker 自動ビルド対象外となる）
```

## エラーハンドリング

- 比較する ref を commit として解決できない場合はエラーで終了する（変更 0 件として成功させない）
- 対象ディレクトリ配下に変更がない場合は空のファイルが生成される

## 注意事項

- このアクションは他のアクション（`get-changed-projects`、`build-docker-images`）の前提条件となります
- ローカルテストでは実際のGitの差分を使用するため、作業ディレクトリの状態に依存します
- プルリクエストのテストでは、ベースブランチが最新の状態である必要があります

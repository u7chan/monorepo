# Build Docker Images Action

このアクションは、Dockerfileを持つプロジェクトのDockerイメージをビルドします。

## 概要

- `build_projects.txt` ファイルから対象プロジェクトを読み取り
- 各プロジェクトのDockerイメージをビルド
- マルチステージビルドに対応（ステージ指定可能）
- プレビルドスクリプトの自動実行
- 複数のタグを1回のビルドで付与
- GitHub Container Registry (GHCR) 形式のタグ付け

## 入力パラメータ

| パラメータ | 説明 | 必須 | デフォルト値 |
|-----------|------|------|-------------|
| `stage` | Dockerビルドの対象ステージ（`--target` オプション） | Yes | - |
| `image_tags` | スペース区切りのイメージタグ | No | `latest` |
| `build_args` | 全プロジェクトのビルドへ渡す `KEY=VALUE`（スペース区切り） | No | - |
| `output` | `docker build` の `--output`。`type=cacheonly` ならイメージを書き出さず検証だけ行う | No | - |
| `cache_mode` | Buildx の GitHub Actions キャッシュ（`type=gha`）設定。空（無効）、`read`（参照のみ）、`readwrite`（参照と保存） | No | - |

自動実行の CD は `latest` と `sha-<short sha>` を渡し、1 回のビルドで複数の `-t` を付与します。`cache_mode` を指定したときは `docker buildx build` を使い、`output` が空なら `--load` を付与して後続の `docker push` からイメージを参照できるようにします。

## 使用例

### GitHub Actions ワークフロー内での使用

```yaml
- name: Build Docker Images
  uses: ./.github/actions/build-docker-images
  with:
    stage: production
```

### 開発環境用ビルド

```yaml
- name: Build Docker Images (Development)
  uses: ./.github/actions/build-docker-images
  with:
    stage: development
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

- name: Push Docker Images
  uses: ./.github/actions/push-docker-images
  with:
    username: ${{ github.actor }}
    password: ${{ secrets.PRIVATE_REPO_TOKEN }}
```

## 前提条件

1. `build_projects.txt` ファイルが存在すること
   - このファイルは `get-changed-projects` アクションで生成されます
2. 各プロジェクトに `Dockerfile` が存在すること
3. `GITHUB_REPOSITORY` 環境変数が設定されていること（GitHub Actions環境では自動設定）

## ローカルテスト

### 基本的なテスト

```bash
cd .github/actions/build-docker-images
./test-multi-tags.sh
```

このテストはフェイクの `docker` コマンドで引数を記録し、複数タグが 1 回の `docker build` に `-t` で渡されることを検証します。

### リポジトリの状態を使うテスト

```bash
cd .github/actions/build-docker-images
./test-local.sh
```

このテストスクリプトは以下の処理を実行します：

1. テスト用の `build_projects.txt` を作成（`projects/chatbot-ui` を含む）
2. `GITHUB_REPOSITORY` 環境変数をモック設定
3. `production` ステージでビルドを実行

### 手動テスト

```bash
cd .github/actions/build-docker-images

# 1. テスト用のbuild_projects.txtを作成
echo -e "projects/chatbot-ui\nprojects/portfolio" > build_projects.txt

# 2. GitHub環境変数をモック
export GITHUB_REPOSITORY="your-username/your-repo"

# 3. スクリプトを実行
./build-docker-images.sh "production"

# 4. クリーンアップ
rm build_projects.txt
```

### 異なるステージでのテスト

```bash
# 開発ステージでビルド
./build-docker-images.sh "development"

# テストステージでビルド
./build-docker-images.sh "test"

# ステージ指定なしでビルド（Dockerfileにステージが存在しない場合）
./build-docker-images.sh "nonexistent-stage"
```

## ファイル構成

```
.github/actions/build-docker-images/
├── action.yml               # アクション定義
├── build-docker-images.sh   # メインスクリプト
├── test-local.sh            # 現在のリポジトリで実行するテスト
├── test-multi-tags.sh       # 複数タグのテスト
└── README.md               # このファイル
```

## 動作仕様

### ビルドプロセス

1. **入力検証**
   - `stage` パラメータの存在確認
   - `build_projects.txt` ファイルの存在確認

2. **プロジェクト情報の取得**
   - 現在のコミットハッシュを取得（`git rev-parse --short HEAD`）
   - `build_projects.txt` からプロジェクトリストを読み取り

3. **各プロジェクトの処理**
   - プロジェクト名の抽出（パスの最後の部分）
   - GHCR URI の構築：`ghcr.io/$GITHUB_REPOSITORY/$project_name:latest`
   - Dockerfileの存在確認

4. **プレビルドスクリプトの実行**
   - プロジェクトディレクトリに `pre-docker-build.sh` が存在する場合は実行
   - スクリプトに実行権限を付与して実行

5. **Dockerビルド**
   - 指定されたステージがDockerfile内に存在するかチェック
   - ステージが存在する場合：`--target` オプション付きでビルド
   - ステージが存在しない場合：通常のビルド

### ステージ検出

スクリプトは以下のパターンでDockerfile内のステージを検索します：

```dockerfile
# 検索パターン: "AS {stage}"
FROM node:18 AS development
FROM node:18 AS production
```

### イメージタグ形式

ビルドされるイメージは、`image_tags` で渡した各タグでタグ付けされます：

```
ghcr.io/{GITHUB_REPOSITORY}/{project_name}:{tag}
```

例：

- リポジトリ：`username/monorepo`
- プロジェクト：`projects/portfolio`
- タグ：`latest` と `sha-a1b2c3d`
- 結果：`ghcr.io/username/monorepo/portfolio:latest` と `ghcr.io/username/monorepo/portfolio:sha-a1b2c3d`

### ビルド引数

すべてのビルドで以下のビルド引数が自動的に設定されます：

- `COMMIT_HASH`: 現在のコミットハッシュ（短縮形）

## プレビルドスクリプト

### 概要

各プロジェクトディレクトリに `pre-docker-build.sh` スクリプトが存在する場合、Dockerビルドの前に自動実行されます。

### 使用例

```bash
#!/bin/bash
# projects/my-project/pre-docker-build.sh

# 依存関係のインストール
npm install

# ビルド成果物の生成
npm run build

# 設定ファイルの生成
echo "COMMIT_HASH=${COMMIT_HASH}" > .env.production
```

### 注意事項

- スクリプトはプロジェクトディレクトリ内で実行されます
- 実行権限は自動的に付与されます
- スクリプトが失敗した場合、そのプロジェクトはビルドせず、残りのプロジェクトへ進みます

## プロジェクト形式のサポート

### カンマ区切り形式

```
projects/portfolio,projects/chatbot-ui,projects/api
```

### 改行区切り形式

```
projects/portfolio
projects/chatbot-ui
projects/api
```

両方の形式に対応しており、自動的に検出されます。

## エラーハンドリング

- `stage` パラメータが未指定の場合はエラーで終了
- `build_projects.txt` が存在しない場合はエラーで終了
- `build_projects.txt` が空の場合は正常終了（ビルド対象なし）
- Dockerfileが存在しないプロジェクトは警告を出力してスキップ
- Dockerビルドやプレビルドスクリプトが失敗した場合は、残りのプロジェクトをビルドしてからエラーで終了

## 注意事項

- このアクションは `get-changed-projects` アクションの後に実行してください
- ビルドされたイメージは後続の `push-docker-images` アクションで使用されます
- ローカルテストではDockerデーモンが実行されている必要があります
- マルチステージビルドを使用する場合は、Dockerfile内でステージ名を適切に定義してください
- プレビルドスクリプトは必要に応じて各プロジェクトに配置してください

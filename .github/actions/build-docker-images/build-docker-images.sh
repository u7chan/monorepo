#!/bin/bash

# Docker イメージをビルドするスクリプト
# GitHub Actionとローカルテストの両方で使用

set -e

STAGE="$1"
# スペース区切りのタグ一覧。自動 CD は latest と sha-<commit> の2つを付与する。
IMAGE_TAGS="${2:-latest}"
# スペース区切りの KEY=VALUE。全プロジェクトのビルドへ渡す（宣言していない Dockerfile では使われない）。
EXTRA_BUILD_ARGS="${3:-}"
# 空なら従来どおりイメージを書き出す。検証だけなら type=cacheonly で書き出しを省く。
OUTPUT="${4:-}"
# 空なら従来の docker build。read / readwrite なら docker buildx build で GHA キャッシュを使う。
CACHE_MODE="${5:-}"

# ステージパラメータのチェック
if [[ -z "$STAGE" ]]; then
  echo "Error: Stage parameter is required."
  exit 1
fi

if [[ -z "$IMAGE_TAGS" ]]; then
  echo "Error: Image tag parameter is required."
  exit 1
fi

if [[ -n "$CACHE_MODE" && "$CACHE_MODE" != "read" && "$CACHE_MODE" != "readwrite" ]]; then
  echo "Error: Invalid cache_mode '$CACHE_MODE'. Expected 'read', 'readwrite', or empty."
  exit 1
fi

echo "> Building Docker images for stage: $STAGE"
echo "> Docker image tags: $IMAGE_TAGS"
if [[ -n "$CACHE_MODE" ]]; then
  echo "> Buildx GHA cache mode: $CACHE_MODE"
fi

DOCKER_BUILD_CMD=(docker build)
if [[ -n "$CACHE_MODE" ]]; then
  DOCKER_BUILD_CMD=(docker buildx build)
fi

BUILD_OPTIONS=()
read -ra EXTRA_BUILD_ARG_LIST <<< "$EXTRA_BUILD_ARGS"
for build_arg in "${EXTRA_BUILD_ARG_LIST[@]}"; do
  BUILD_OPTIONS+=(--build-arg "$build_arg")
done
if [[ -n "$OUTPUT" ]]; then
  BUILD_OPTIONS+=(--output "$OUTPUT")
elif [[ -n "$CACHE_MODE" ]]; then
  # docker-container ドライバは --load がないと後続の docker push からイメージを参照できない
  BUILD_OPTIONS+=(--load)
fi

# build_projects.txt ファイルが存在するかチェック
if [[ ! -f "build_projects.txt" ]]; then
  echo "Error: build_projects.txt not found. Please run get-changed-projects first."
  exit 1
fi

# ファイルが空でないかチェック
if [[ ! -s "build_projects.txt" ]]; then
  echo "No projects to build."
  exit 0
fi

# 現在のコミットハッシュを取得
COMMIT_HASH=$(git rev-parse --short HEAD)
echo "Commit hash: $COMMIT_HASH"

# build_projects.txt からプロジェクトを読み取り
BUILD_PROJECTS=$(cat build_projects.txt)
echo "Projects to build: $BUILD_PROJECTS"

# カンマ区切りの場合とファイルの各行の場合の両方に対応
# （環境変数経由とファイル直接読み込みの両方をサポート）
if [[ "$BUILD_PROJECTS" == *","* ]]; then
  # 環境変数BUILD_PROJECTからカンマ区切りで読み込んだ場合
  IFS=',' read -ra PROJECT_ARRAY <<< "$BUILD_PROJECTS"
else
  # ファイルから改行区切りで読み込んだ場合
  mapfile -t PROJECT_ARRAY < build_projects.txt
fi

echo "Build project count: ${#PROJECT_ARRAY[@]}"

# `||` の左側で呼ぶため、この中では set -e が効かない。失敗し得るコマンドは個別に return する。
build_project() {
  local project="$1"
  local project_name
  # プロジェクト名を取得（パスの最後の部分）
  project_name=$(basename "$project")

  if [[ -z "$GITHUB_REPOSITORY" ]]; then
    GITHUB_REPOSITORY="test"
  fi

  GHCR_URIS=()
  TAG_ARGS=()
  for tag in $IMAGE_TAGS; do
    GHCR_URI="ghcr.io/$GITHUB_REPOSITORY/$project_name:$tag"
    GHCR_URIS+=("$GHCR_URI")
    TAG_ARGS+=(-t "$GHCR_URI")
  done

  DOCKER_FILE="$project/Dockerfile"
  SEARCH_KEYWORD="AS $STAGE"
  PREBUILD_SCRIPT_NAME="pre-docker-build.sh"

  echo ""
  echo "=== Building project: $project ==="
  for uri in "${GHCR_URIS[@]}"; do
    echo "GHCR_URI: $uri"
  done
  echo "PROJECT_DIR: $project"
  echo "DOCKER_FILE: $DOCKER_FILE"
  echo "SEARCH_KEYWORD: $SEARCH_KEYWORD"

  # Dockerfileの存在チェック
  if [[ ! -f "$DOCKER_FILE" ]]; then
    echo "Error: Dockerfile not found at $DOCKER_FILE"
    return 0
  fi

  # プレビルドスクリプトがプロジェクト配下に存在する場合は実行
  if [[ -f "$project/$PREBUILD_SCRIPT_NAME" ]]; then
    echo "Running pre-build script: $PREBUILD_SCRIPT_NAME"
    (cd "$project" && chmod +x "$PREBUILD_SCRIPT_NAME" && "./$PREBUILD_SCRIPT_NAME") || return 1
  fi

  local project_build_options=("${BUILD_OPTIONS[@]}")
  if [[ "$CACHE_MODE" == "read" || "$CACHE_MODE" == "readwrite" ]]; then
    project_build_options+=(--cache-from "type=gha,scope=${project_name}-final")
  fi
  if [[ "$CACHE_MODE" == "readwrite" ]]; then
    # キャッシュ保存失敗で配信ビルド自体を落とさないため ignore-error=true を付ける
    project_build_options+=(--cache-to "type=gha,mode=max,scope=${project_name}-final,ignore-error=true")
  fi

  # Dockerfile内に指定したステージが存在するかチェック
  if grep -q "$SEARCH_KEYWORD" "$DOCKER_FILE" 2>/dev/null; then
    echo "Found stage: $STAGE"
    echo "Building with target: $STAGE"
    "${DOCKER_BUILD_CMD[@]}" --build-arg COMMIT_HASH="$COMMIT_HASH" "${project_build_options[@]}" "${TAG_ARGS[@]}" --target="$STAGE" "$project" || return 1
  else
    echo "Stage '$STAGE' not found in Dockerfile"
    echo "Building without target"
    "${DOCKER_BUILD_CMD[@]}" --build-arg COMMIT_HASH="$COMMIT_HASH" "${project_build_options[@]}" "${TAG_ARGS[@]}" "$project" || return 1
  fi

  for uri in "${GHCR_URIS[@]}"; do
    echo "Successfully built: $uri"
  done
}

FAILED_PROJECTS=()
for project in "${PROJECT_ARRAY[@]}"; do
  # 空行をスキップ
  [[ -z "$project" ]] && continue

  build_project "$project" || FAILED_PROJECTS+=("$project")
done

echo ""
if [[ ${#FAILED_PROJECTS[@]} -gt 0 ]]; then
  echo "Error: Failed to build: ${FAILED_PROJECTS[*]}"
  exit 1
fi
echo "Docker image build completed."

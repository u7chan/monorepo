#!/bin/bash

# build-docker-images のタグ付けテスト
# What: ビルド引数と出力先の指定を docker build へ渡し、省略時は付けないことと、
#       スペース区切りの複数タグを1回の docker build に -t で渡し、
#       COMMIT_HASH と --target を維持することと、
#       1つのプロジェクトが失敗しても残りをビルドしてから失敗で終わることを検証する

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$SCRIPT_DIR/build-docker-images.sh"

PASS=0
FAIL=0

assert_eq() {
  local label="$1"
  local expected="$2"
  local actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    echo "  PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $label"
    echo "    expected: $expected"
    echo "    actual:   $actual"
    FAIL=$((FAIL + 1))
  fi
}

assert_contains() {
  local label="$1"
  local expected="$2"
  local file="$3"
  if grep -qF -- "$expected" "$file"; then
    echo "  PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $label (not found: $expected)"
    echo "    log: $(cat "$file")"
    FAIL=$((FAIL + 1))
  fi
}

WORK_DIR="$(mktemp -d)"
cleanup() {
  [[ "${BASH_SUBSHELL:-0}" -eq 0 ]] || return 0
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# Docker を実行せず、渡された引数を記録するフェイクを用意する
mkdir -p "$WORK_DIR/bin" "$WORK_DIR/projects/example"
cat > "$WORK_DIR/bin/docker" << 'EOF'
#!/bin/bash
echo "docker $*" >> "$DOCKER_LOG"
[[ "${*: -1}" != "${FAILING_PROJECT:-}" ]]
EOF
chmod +x "$WORK_DIR/bin/docker"

cat > "$WORK_DIR/projects/example/Dockerfile" << 'EOF'
FROM scratch AS test
FROM scratch AS final
EOF

cd "$WORK_DIR"
git init -q -b main .
git config user.email "test@example.com"
git config user.name "test"
git add -A
git commit -q -m base

echo "projects/example" > build_projects.txt

export DOCKER_LOG="$WORK_DIR/docker.log"
export GITHUB_REPOSITORY="owner/repo"
export PATH="$WORK_DIR/bin:$PATH"

echo "=== 複数タグのビルドテスト ==="

bash "$SCRIPT" "final" "latest sha-abc1234" > "$WORK_DIR/script.log" 2>&1

assert_eq "docker build の呼び出し回数" "1" "$(grep -c '^docker build' "$DOCKER_LOG")"
assert_eq "-t の数" "2" "$(grep -o -- '-t ' "$DOCKER_LOG" | wc -l | tr -d ' ')"
assert_contains "latest タグを付与する" "-t ghcr.io/owner/repo/example:latest" "$DOCKER_LOG"
assert_contains "SHA タグを付与する" "-t ghcr.io/owner/repo/example:sha-abc1234" "$DOCKER_LOG"
assert_contains "COMMIT_HASH を渡す" "--build-arg COMMIT_HASH=" "$DOCKER_LOG"
assert_contains "final ステージを対象にする" "--target=final" "$DOCKER_LOG"
assert_eq "出力先の指定がなければ --output を付けない" "0" "$(grep -c -- '--output' "$DOCKER_LOG" || true)"

echo ""
echo "=== ビルド引数と出力先のテスト ==="

: > "$DOCKER_LOG"
bash "$SCRIPT" "test" "ci-test" "FOO=1 BAR=two" "type=cacheonly" > "$WORK_DIR/script.log" 2>&1

assert_contains "1 つ目のビルド引数を渡す" "--build-arg FOO=1" "$DOCKER_LOG"
assert_contains "2 つ目のビルド引数を渡す" "--build-arg BAR=two" "$DOCKER_LOG"
assert_contains "出力先を渡す" "--output type=cacheonly" "$DOCKER_LOG"
assert_contains "test ステージを対象にする" "--target=test" "$DOCKER_LOG"

echo ""
echo "=== 一部のビルドが失敗したときのテスト ==="

mkdir -p projects/broken projects/bad-prebuild projects/last
cp projects/example/Dockerfile projects/broken/
cp projects/example/Dockerfile projects/bad-prebuild/
cp projects/example/Dockerfile projects/last/
printf '#!/bin/bash\nexit 3\n' > projects/bad-prebuild/pre-docker-build.sh
echo "projects/broken,projects/bad-prebuild,projects/last" > build_projects.txt

: > "$DOCKER_LOG"
rc=0
FAILING_PROJECT="projects/broken" bash "$SCRIPT" "final" "latest" > "$WORK_DIR/script.log" 2>&1 || rc=$?

assert_eq "失敗で終わる" "1" "$rc"
assert_contains "残りのプロジェクトをビルドする" "--target=final projects/last" "$DOCKER_LOG"
assert_eq "プレビルドに失敗したプロジェクトはビルドしない" "0" "$(grep -c 'projects/bad-prebuild$' "$DOCKER_LOG" || true)"
assert_contains "失敗したプロジェクトを示す" "Failed to build: projects/broken projects/bad-prebuild" "$WORK_DIR/script.log"
assert_eq "失敗したプロジェクトを成功と示さない" "ghcr.io/owner/repo/last:latest" "$(sed -n 's/^Successfully built: //p' "$WORK_DIR/script.log")"

echo "projects/example" > build_projects.txt

echo ""
echo "=== アクション経由の入力のテスト ==="

# action.yml の run をそのまま実行する。式が残っていれば Bash の構文エラーで失敗する
RUN_BLOCK="$(sed -n '/^      run: |$/,$p' "$SCRIPT_DIR/action.yml" | tail -n +2)"
: > "$DOCKER_LOG"
GITHUB_ACTION_PATH="$SCRIPT_DIR" STAGE="test" IMAGE_TAGS="ci-test" \
  BUILD_ARGS='LABEL=$HOME CMD=$(id) GLOB=*' OUTPUT="type=cacheonly" \
  bash -c "$RUN_BLOCK" > "$WORK_DIR/script.log" 2>&1

assert_contains "変数を展開せずに渡す" '--build-arg LABEL=$HOME' "$DOCKER_LOG"
assert_contains "コマンド置換を実行せずに渡す" '--build-arg CMD=$(id)' "$DOCKER_LOG"
assert_contains "glob を展開せずに渡す" '--build-arg GLOB=*' "$DOCKER_LOG"
assert_contains "アクション経由で出力先を渡す" "--output type=cacheonly" "$DOCKER_LOG"
assert_eq "cache_mode 未指定なら従来の docker build を使う" "1" "$(grep -c '^docker build ' "$DOCKER_LOG")"

echo ""
echo "=== Buildx GHA キャッシュのテスト ==="

: > "$DOCKER_LOG"
bash "$SCRIPT" "test" "ci-test" "" "type=cacheonly" "read" > "$WORK_DIR/script.log" 2>&1

assert_eq "read 時は docker buildx build を使う" "1" "$(grep -c '^docker buildx build ' "$DOCKER_LOG")"
assert_contains "read 時はプロジェクト別の cache-from を渡す" "--cache-from type=gha,scope=example-final" "$DOCKER_LOG"
assert_eq "read 時は cache-to を付けない" "0" "$(grep -c -- '--cache-to' "$DOCKER_LOG" || true)"
assert_contains "output 指定時は --output を渡す" "--output type=cacheonly" "$DOCKER_LOG"
assert_eq "output 指定時は --load を付けない" "0" "$(grep -c -- '--load' "$DOCKER_LOG" || true)"

: > "$DOCKER_LOG"
bash "$SCRIPT" "final" "latest sha-abc1234" "" "" "readwrite" > "$WORK_DIR/script.log" 2>&1

assert_eq "readwrite 時は docker buildx build を使う" "1" "$(grep -c '^docker buildx build ' "$DOCKER_LOG")"
assert_contains "readwrite 時は cache-from を渡す" "--cache-from type=gha,scope=example-final" "$DOCKER_LOG"
assert_contains "readwrite 時は mode=max と ignore-error=true で cache-to を渡す" "--cache-to type=gha,mode=max,scope=example-final,ignore-error=true" "$DOCKER_LOG"
assert_contains "output 未指定の buildx 時は --load を付ける" "--load" "$DOCKER_LOG"

: > "$DOCKER_LOG"
rc=0
bash "$SCRIPT" "final" "latest" "" "" "invalid" > "$WORK_DIR/script.log" 2>&1 || rc=$?
assert_eq "不正な cache_mode は失敗する" "1" "$rc"
assert_eq "不正な cache_mode では docker を呼ばない" "0" "$(wc -l < "$DOCKER_LOG" | tr -d ' ')"

echo ""
echo "=== Results ==="
echo "Passed: $PASS"
echo "Failed: $FAIL"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi

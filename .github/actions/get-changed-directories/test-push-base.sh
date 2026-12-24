#!/bin/bash

# push の CD の比較元のテスト
# What: 直前の CD が成功していれば push の before を、失敗やキャンセルなら
#       最後に成功した CD の commit を比較元にすることと、
#       その範囲の途中で取り消した変更も検出することを検証する

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$SCRIPT_DIR/resolve-push-base.sh"

PASS=0
FAIL=0

# 実行は「ID:状態:結果」で書く。head_sha は sha-<ID> になる
runs_json() {
  printf '%s\n' "$@" | jq -Rn '{workflow_runs: [inputs | select(. != "") | split(":")
    | {id: (.[0] | tonumber), status: .[1], conclusion: (if .[2] == "" then null else .[2] end), head_sha: "sha-\(.[0])"}]}'
}

assert_base() {
  local label="$1"
  local expected="$2"
  shift 2
  local actual
  actual="$(runs_json "$@" | bash "$SCRIPT" before 10 2>/dev/null)" || actual="(exit $?)"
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

echo "=== push の CD の比較元のテスト ==="

assert_base "直前の CD が成功していれば before" before \
  "10:in_progress:" "9:completed:success" "8:completed:failure"
assert_base "直前の CD が失敗していれば最後に成功した commit" sha-8 \
  "10:in_progress:" "9:completed:failure" "8:completed:success" "7:completed:success"
assert_base "失敗とキャンセルが続いても最後に成功した commit まで戻る" sha-6 \
  "9:completed:cancelled" "8:completed:failure" "7:completed:timed_out" "6:completed:success"
assert_base "終わっていない実行は判断に使わない" before \
  "9:queued:" "8:completed:success"
assert_base "後から始まった実行は判断に使わない" before \
  "12:completed:failure" "11:completed:success" "9:completed:success"
assert_base "一覧の並び順に依存しない" sha-7 \
  "7:completed:success" "9:completed:failure" "8:completed:failure"
assert_base "成功した実行がなければ記録にある最初の push の直前" sha-7^ \
  "9:completed:failure" "8:completed:cancelled" "7:completed:failure"
assert_base "過去の実行がなければ before" before ""

older_success="$( (runs_json "9:completed:failure" "8:completed:failure"; runs_json "3:completed:success" "2:completed:success") \
  | bash "$SCRIPT" before 10 2>/dev/null)"
if [[ "$older_success" == "sha-3" ]]; then
  echo "  PASS: 直近の一覧にない成功は、成功だけの一覧から選ぶ"
  PASS=$((PASS + 1))
else
  echo "  FAIL: 直近の一覧にない成功は、成功だけの一覧から選ぶ (actual: $older_success)"
  FAIL=$((FAIL + 1))
fi

if echo '{"message":"Not Found"}' | bash "$SCRIPT" before 10 >/dev/null 2>&1; then
  echo "  FAIL: 実行一覧でない応答では失敗する"
  FAIL=$((FAIL + 1))
else
  echo "  PASS: 実行一覧でない応答では失敗する"
  PASS=$((PASS + 1))
fi

echo ""
echo "=== 範囲の途中で取り消した変更のテスト ==="

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
cd "$WORK_DIR"
git init -q -b main .
git config user.email "test@example.com"
git config user.name "test"

commit() {
  git add projects
  git commit -q -m "$1"
}

assert_detected() {
  local label="$1"
  local expected="$2"
  shift 2
  bash "$SCRIPT_DIR/get-changed-dirs.sh" "$@" > script.log 2>&1 || true
  local actual
  actual="$(paste -sd, - < changed_dirs.txt)"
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

mkdir -p projects/a projects/b projects/c
for project in a b c; do echo 0 > "projects/$project/package.json"; done
commit "last successful deploy"
git tag succeeded
echo 1 > projects/a/package.json
echo broken > projects/b/package.json
commit "a is deployed and b fails"
echo 0 > projects/a/package.json
echo fixed > projects/b/package.json
commit "revert a and fix b"

assert_detected "取り消したプロジェクトも検出する" "projects/a,projects/b" HEAD succeeded

git switch -q -c topic
echo 1 > projects/c/package.json
commit "change c"
git switch -q main
git merge -q --no-ff -m "merge topic" topic
git tag merged
git revert --no-edit -m 1 HEAD > /dev/null
assert_detected "マージコミットの変更を取り消しても検出する" "projects/c" HEAD "merged^"

GITHUB_BASE_REF=base
git update-ref refs/remotes/origin/base succeeded
export GITHUB_BASE_REF
assert_detected "PR ではベースとの差分だけを使う" "projects/b"

echo ""
echo "=== Results ==="
echo "Passed: $PASS"
echo "Failed: $FAIL"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi

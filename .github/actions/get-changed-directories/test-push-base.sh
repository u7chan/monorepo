#!/bin/bash

# push の CD の比較元のテスト
# What: 直前の CD が成功していれば push の before を、失敗やキャンセルなら
#       最後に成功した CD の commit を比較元にすることを検証する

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
assert_base "成功した実行がなければ before" before \
  "9:completed:failure"
assert_base "過去の実行がなければ before" before ""

if echo '{"message":"Not Found"}' | bash "$SCRIPT" before 10 >/dev/null 2>&1; then
  echo "  FAIL: 実行一覧でない応答では失敗する"
  FAIL=$((FAIL + 1))
else
  echo "  PASS: 実行一覧でない応答では失敗する"
  PASS=$((PASS + 1))
fi

echo ""
echo "=== Results ==="
echo "Passed: $PASS"
echo "Failed: $FAIL"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi

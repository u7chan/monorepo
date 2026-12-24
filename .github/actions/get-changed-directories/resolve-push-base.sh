#!/bin/bash

# push の CD が変更検出に使う、比較の古い側の commit を決めるスクリプト
#
# 使用方法:
#   ./resolve-push-base.sh <push の before> <現在の run ID> < CD の実行一覧の JSON
#
# 実行一覧は `GET /repos/{owner}/{repo}/actions/workflows/{workflow}/runs` の応答をそのまま渡す。

set -euo pipefail

PUSH_BEFORE="$1"
CURRENT_RUN_ID="$2"

# 常に最後の成功を起点にしない: docs だけの push は CD が起動しないので、その分の変更まで毎回拾ってしまう
base="$(jq -er --arg before "$PUSH_BEFORE" --argjson current "$CURRENT_RUN_ID" '
  [.workflow_runs[] | select(.id < $current and .status == "completed")]
  | sort_by(-.id)
  | if length == 0 or .[0].conclusion == "success" then $before
    else (map(select(.conclusion == "success"))[0].head_sha // $before)
    end
')"

if [[ "$base" != "$PUSH_BEFORE" ]]; then
  echo "Previous CD run did not succeed. Comparing from the last successful run: $base" >&2
fi

echo "$base"

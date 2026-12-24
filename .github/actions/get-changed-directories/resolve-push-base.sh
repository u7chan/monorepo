#!/bin/bash

# push の CD が変更検出に使う、比較の古い側の commit を決めるスクリプト
#
# 使用方法:
#   ./resolve-push-base.sh <push の before> <現在の run ID> < CD の実行一覧の JSON
#
# 実行一覧は `GET /repos/{owner}/{repo}/actions/workflows/{workflow}/runs` の応答をそのまま渡す。
# 複数の応答を続けて渡せる（直近の実行と、成功だけに絞った実行）。

set -euo pipefail

PUSH_BEFORE="$1"
CURRENT_RUN_ID="$2"

# 常に最後の成功を起点にしない: docs だけの push は CD が起動しないので、その分の変更まで毎回拾ってしまう
# 成功が一度もなければ、記録にある最初の push から比べる
base="$(jq -ser --arg before "$PUSH_BEFORE" --argjson current "$CURRENT_RUN_ID" '
  [.[].workflow_runs[] | select(.id < $current and .status == "completed")]
  | sort_by(-.id)
  | if length == 0 or .[0].conclusion == "success" then $before
    else (map(select(.conclusion == "success"))[0].head_sha // (.[-1].head_sha + "^"))
    end
')"

if [[ "$base" != "$PUSH_BEFORE" ]]; then
  echo "Previous CD run did not succeed. Comparing from: $base" >&2
fi

echo "$base"

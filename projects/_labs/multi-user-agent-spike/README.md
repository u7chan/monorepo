# multi-user-agent-spike

知人までの複数ユーザーが、互いのデータに触れずに使えるエージェントランタイムが成立するかを確かめるスパイクです（[#3143](https://github.com/u7chan/monorepo/issues/3143)）。

今あるのは `agent-sandbox-controller` と、実コンテナへの攻撃テストだけです。LLM と Discord はまだつないでいません。

## 用語

| 用語                     | 意味                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| user                     | 利用者。データの持ち主で、誰が触れるかはここだけで決まる                                 |
| agent                    | 動かし方の定義（モデル・システムプロンプト・使えるツールなど）。持ち主の判定には使わない |
| session                  | 1 つの会話。必ず 1 人の user に属する                                                    |
| agent-api                | 会話・LLM・エージェントループを持つ常駐サービス（未実装）                                |
| agent-sandbox-controller | 持ち主を照合して、agent-sandbox の作成・実行・破棄を代行する常駐サービス                 |
| agent-sandbox            | session に最大 1 つ割り当てる、使い捨てのコンテナ                                        |

```text
agent-api ──(Unix ソケット + トークン)──> agent-sandbox-controller ──(Docker)──> agent-sandbox
```

## 動かす

[Bun](https://bun.com/) 1.5 以降と、Linux の Docker（cgroup v2）を使います。

```sh
bun install
bun run ci              # 型・lint・整形・単体テスト（Docker 不要）
bun run test:isolation  # 実コンテナへの攻撃テスト
```

controller だけを起動する場合は、`.env.example` を `.env` にコピーして `CONTROLLER_TOKEN` を設定します。

```sh
bun run sandbox:build
bun run controller
```

## API

`data/controller.sock` で待ち受けます。すべて `POST` で、`Authorization: Bearer <CONTROLLER_TOKEN>` が必要です。

| パス       | 入力                    | 動作                                                       |
| ---------- | ----------------------- | ---------------------------------------------------------- |
| `/create`  | `user_id`, `session_id` | agent-sandbox を作る。すでにあれば何もしない               |
| `/exec`    | 上記と `command`        | `bash -c` で実行し、終わったら残ったプロセスをすべて止める |
| `/destroy` | `user_id`, `session_id` | agent-sandbox を作業ファイルごと消す                       |

| 状態コード | 意味                                                     |
| ---------- | -------------------------------------------------------- |
| 400        | 入力の誤り。イメージやマウントなど、余分な項目も拒否する |
| 401        | トークンの誤り                                           |
| 403        | session の持ち主ではない                                 |
| 404        | agent-sandbox がない                                     |
| 409        | 作成・実行・破棄の途中                                   |
| 429        | 同時実行数の上限                                         |

`/exec` の `stopped` は、途中で止めた理由（`timeout` / `output` / `aborted`）です。`sandbox` が `discarded` なら、プロセスを止めきれなかったため agent-sandbox ごと捨てています。

## 制限

| 項目                       | 値                                            |
| -------------------------- | --------------------------------------------- |
| 同時に動かす agent-sandbox | 全体で 2、1 user につき 1                     |
| 作業領域 `/workspace`      | tmpfs 256 MiB                                 |
| `/tmp`                     | tmpfs 32 MiB                                  |
| メモリ                     | 512 MiB（tmpfs の使用分を含む。スワップなし） |
| CPU / プロセス数           | 1 / 128                                       |
| 1 回の実行                 | 60 秒、出力 64 KiB                            |
| 使われない agent-sandbox   | 15 分で破棄                                   |
| agent-sandbox の寿命       | 60 分。controller が止まっていても終了する    |

## 分かったこと

- Docker 既定のログドライバーのままだと、`/proc/1/fd/1` への書き込みがホストのログに溜まる。作業領域に上限をかけても、ここからディスクを埋められるため `none` にした。
- `docker exec` のクライアントを止めても、コンテナ内のプロセスは動き続ける。実行のたびに `kill -9 -1` で回収している。
- メモリを使い切ると、コンテナの PID 1 まで止められて作業領域ごと消えることがある（12 回中 2 回）。コマンド側の `oom_score_adj` を上げ、先に止まるようにした（同じ操作で 25 回中 0 回）。
- tmpfs の使用分はメモリの上限に含まれる。作業領域を使い切ると、プロセスが使えるメモリはその分減る。

## 未検証

- 作り直しても残る作業領域と、その容量制限・保存総量・保持期限。今は破棄すると作業ファイルも消える。
- LLM と Discord をつないだときの、履歴や返信の混入。
- Kata（ホストの KVM は未確認）。

## 残るリスク

- runc なのでホストとカーネルを共有する。攻撃テストに通っても、VM と同等の隔離とはみなさない。
- controller 自体は Docker を操作でき、侵害されるとホストの root 相当の権限を取られうる。
- controller のトークンを持つ相手は、どの user としても操作できる。user の認証は agent-api の責任になる。

# multi-user-agent-spike

知人までの複数ユーザーが、互いのデータに触れずに使えるエージェントランタイムが成立するかを確かめるスパイクです（[#3143](https://github.com/u7chan/monorepo/issues/3143)）。

今あるのは `agent-sandbox-controller`、エージェントループ、実コンテナへの攻撃テストです。Discord はまだつないでおらず、手元の `bun run chat` で会話を試せます。

## 用語

| 用語                     | 意味                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| user                     | 利用者。データの持ち主で、誰が触れるかはここだけで決まる                                 |
| agent                    | 動かし方の定義（モデル・システムプロンプト・使えるツールなど）。持ち主の判定には使わない |
| session                  | 1 つの会話。必ず 1 人の user に属する                                                    |
| agent-api                | 会話・LLM・エージェントループを持つ部品。今は `bun run chat` から直接使う                |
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

会話を試す場合は、`.env.example` を `.env` にコピーして `CONTROLLER_TOKEN` と、OpenAI 互換の LLM の接続先（`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`）を設定します。

```sh
bun run sandbox:build
bun run controller                # 起動したままにする
bun run chat user-a session-1     # 別の端末で。引数は user_id と session_id
```

`chat` は渡された `user_id` を確かめません。利用者の認証は、入口（Discord）をつなぐときに加えます。

## エージェント

- ツールは `bash` だけ。LLM が決められるのはコマンドで、操作先の `user_id` と `session_id` は呼び出し側が固定する。
- agent-sandbox は、最初に `bash` を使うときに作る。期限切れなどで消えていたら作り直し、空になったことを LLM に伝える。
- session の開始時に、agent の設定（システムプロンプトとモデル）を写して保存する。
- 1 回の依頼につき、LLM の呼び出しは 20 回、全体で 5 分まで。
- 途中で失敗した依頼は、履歴に残さない。そのとき作ったファイルは残る。

## agent-sandbox-controller の API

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
- 実際の LLM での動作。並行実行で履歴・ツール結果・返信が混ざらないことは、応答を決め打ちした LLM で確かめた。
- 長い会話。履歴の要約や切り詰めはない。
- user ごとの LLM の利用量の上限。
- Discord をつないだときの、利用者の認証と返信先。
- Kata（ホストの KVM は未確認）。

## 残るリスク

- runc なのでホストとカーネルを共有する。攻撃テストに通っても、VM と同等の隔離とはみなさない。
- controller 自体は Docker を操作でき、侵害されるとホストの root 相当の権限を取られうる。
- controller のトークンを持つ相手は、どの user としても操作できる。user の認証は agent-api の責任になる。

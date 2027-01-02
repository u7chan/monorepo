# 会話の圧縮（compaction）表示

pi SDK はコンテキストが上限に近づくと会話を自動で compaction（古いメッセージを要約へ置き換えて context から外す）する。GUI の圧縮ボタンから手動で起こすこともできる。BFF はその結果を履歴として残し、GUI は圧縮位置の区切りと要約を出す。DTO は [api-sessions.md](api-sessions.md)、SSE イベントは [api-session-runtime.md](api-session-runtime.md#get-apisessionsidevents)、保存を見据えた要件は [persistence.md](persistence.md) を正とする。

## SDK が起きること

- `compaction_end` の時点で、SDK は compaction entry を SessionManager に積み、`session.messages` を「最新の compaction の要約 + `firstKeptEntryId` 以降 + 圧縮後に積まれた分」へ組み替える。`getBranch()` には圧縮前の元 entry も残る（BFF は `SessionManager.inMemory`）
- `CompactionEntry` は `id` / `parentId` / `timestamp` / `summary` / `firstKeptEntryId` / `tokensBefore` / `usage` / `fromHook` を持つ。`reason` と `estimatedTokensAfter` は `compaction_end` の `CompactionResult` にしか無く、いつでも読める `session.messages` からは復元できない
- SDK は最新の compaction しか context に残さないため、2 回目以降の圧縮では以前の圧縮位置が `messages` から失われる

## 表示仕様

| 項目 | 仕様 |
| --- | --- |
| 区切り | 圧縮イベントごとに 1 行出す。例 `ここでコンテキストを圧縮しました（自動: 68k tokens から）`。文言は `client/src/lib/compaction.ts` の純関数が持ち、singleColumn（portrait / landscape）でも出す |
| 理由 | `manual` = 手動 / `threshold` = 自動 / `overflow` = 上限超過。区切りと要約一覧の両方で区別する |
| 数値 | 区切りに出すのは `tokensBefore`（pi TUI と同じ）と、圧縮にかかった時間（`CompactionInfo.durationMs` を `formatDurationMs` で整形した値。summary の右端で `要約` の左に、ラベルを付けずに出す。測るのは手動 / 自動の両方で、失敗・中止のときは区切りごと出さないため載らない。ラベルを付けないのは区切りの文が何の時間かを説明しているため）。`estimatedTokensAfter` は推定値であり Context ゲージ（provider 実測）と食い違って見えるため出さない。DTO には保持する |
| 要約 | 各区切りを折りたたみ（既定は畳む）にし、その圧縮の要約を「N回目」の通し番号付きで出す。過去の圧縮も発生位置で読める |
| 位置 | 区切りは全履歴の entry 順で決める（`HistoryItem` の compaction item）。旧 payload（全履歴 API 無し）では最新の 1 件の `beforeMessageIndex` だけを使う |
| 圧縮前の元メッセージ | 全履歴 API（[api-session-state.md](api-session-state.md#get-apisessionsidhistory)）で遡って読める。要約で置き換わった範囲は薄暗く、「要約済み」タグを付ける |
| 反映 | `compaction` イベントで要約と回数を反映し、続く `resync` で最新ページを取り直す（クライアントは取得済みの古いページを保持する）。SDK は送信メッセージを履歴へ入れる前に compaction を走らせることがあるため、その場合は送信メッセージが入ってから `resync` を配る（先に配るとそのメッセージが履歴から消える）。履歴ページを取り込み済みの表示は、ページ取得に失敗しても `payload.messages` で組み直さない（`messages` は有効コンテキストの投影で、圧縮後の残りが tool 呼び出しだけなら空にもなるため、入れ替えると古い会話が消えたように見える）。ただしページが空なら現行ブランチが空ということなので、保持分を捨てて適用する。初期ロードはサーバー payload と履歴ページを正とする |
| 失敗・中断（run の自動圧縮） | `result` が無い / `aborted` / `errorMessage` ありのときは `compaction` も `resync` も配らず、履歴と区切りを変えない（既存の status 遷移とエラー表示に任せる）。手動圧縮は下の「終端の契約」で終端 `resync` を配る |

要約は `messages` に混ぜず `SessionPayload.compactions` として配り、`messages` は従来どおり role `user` / `assistant` だけにする。要約テキストは他の出力と同じマスカーを通してから配る。

## 全履歴の表示（閲覧と段階読み込み）

圧縮で context から外れた元の user / assistant とツール履歴も GUI で遡って読めるようにする。保存の正は従来どおり `session.jsonl` で、表示用の履歴は SDK entry 列（`SessionManager.getBranch()`）から毎回投影する（会話の二重保存・ディスク索引は追加しない。API は [api-session-state.md](api-session-state.md#get-apisessionsidhistory)）。

- 各 item は SDK entry の id を持ち、メッセージはコンテキスト状態を持つ。
  - `active` = 現在の `session.messages` に生のまま残る
  - `summarized` = 最新の compaction の `firstKeptEntryId` より手前（要約に置き換わった）
  - `excluded` = リトライ / overflow 回復の `context_edit` で context から外れた（要約とは区別し、別のタグで表示する）
- `firstKeptEntryId` は metadata entry（model 変更など）を指し得る。境界はメッセージ entry を探さず「その entry 以降が有効」として位置だけを使う。
- 複数回圧縮しても圧縮イベントは entry の位置に残り、各要約をその場で開ける。現在有効な範囲は最新の SDK 状態（最新 compaction の cut 以降）を正とする。
- 要約で置き換わった範囲は薄暗く表示し、「要約済み」タグを出す。色だけに依存しないよう、最新の有効コンテキストの先頭に境界ラベル（`ここから現在の有効な会話`）を出す。保持された圧縮前の発言（cut 以降）は通常表示のまま。
- 初回は最新ページだけを取り、上端付近で古いページを追加取得する。履歴ページが届くまでの初期表示は `payload.messages` の直近 200 件だけを組み、古い側はページ取得へ委ねる（`LEGACY_INITIAL_MAX_MESSAGES`）。ページ間の連続性は `prevCursor`（先頭 item の直前の id）で検証し、保持分と繋がらない（別タブで `limit` 以上追記された / 分岐が変わった）ときは欠落区間を取り直し、保留中の最新ページと組み合わせて適用する。それでも繋がらないときだけ最新ページで組み直す。取得済みのページはコンテキスト状態の更新だけを受け、閲覧位置は前置き前後の高さの差で補正する（[frontend.md](frontend.md#全履歴のタイムラインと仮想スクロール)）。
- 履歴ページの取得に失敗しても、取り込み済みの item がある間は `payload.messages`（有効コンテキスト）へ表示を戻さない。`resync` のたびに再取得するので、成功したページで表示が追いつく。ページが空なら現行ブランチに item が無いということなので、保持分を捨てて現行ブランチへ揃える（保存に失敗したまま再起動した会話など、正当に空になった状態へ収束させる）。履歴ページを一度も取れていない状態で 404 を受けたとき（セッションが消えた場合）だけ、`payload.messages` の全量での表示に戻る（ライブ本文・送信エコーがある間は保持し、次の resync で全量へ揃える）。

## 計画の補完

`update_plan` の計画（[plan.md](plan.md)）が要約に置き換わると、モデルは自分が出した手順を失う。そこで SDK の `context` フックで、実行中の run の計画がモデルの入力から落ちているときだけ、要約の直後へ 1 つ補う。

- 履歴へは追記しない。呼び出しのたびに現行ブランチから導出するため、再圧縮で重ならず、文脈のリセットの後にも復活しない
- 補った内容は user ロールでモデルへ渡る。過去の自己申告だと明示し、末尾ではなく要約の直後に置く（末尾では、後から届いたユーザーの指示より新しい発言として読まれる）
- 手動圧縮は run の外でしか起きず、次の送信は別の run になるため、補う対象が無い

## 手動圧縮

`ComposerStatus` の Context ゲージの右の圧縮ボタンから `POST /api/sessions/:id/compact` を呼ぶ。SDK の `AgentSession.compact()` は run の外（idle のとき）からしか呼べず、BFF は run 中しか SDK を subscribe していないため、手動経路の listener は `SessionStore` が `compaction_end` の間だけ持つ（`SessionStore.compact()`）。不可逆性（元のメッセージは GUI から戻せない）と課金は、押した時点の確認で示す（`App` の `handleCompact` が `client/src/lib/compaction.ts` の `compactConfirmRequest()` で共通の確認ダイアログを出し、取り消したときは要求を出さない。注意を開く専用のボタンは状態行に置かない）。

### 押せる条件

実効 busy（実行中・キュー待ち・圧縮中）・送信中・設定変更中は押せない。これに加えて、現行の文脈にモデルへ渡る内容が無いとき（コンテキストのクリア / 履歴クリアの直後）も押せない。空の文脈では `compact()` が必ず `Nothing to compact` になるため、確認ダイアログを出してから断るのではなくボタンごと無効にする。押せない理由は「＋」メニューの説明行に出す（状態行には常設せず、composer の高さを動かさない）。可否は payload の `canResetContext`（現行の文脈にモデルへ渡る内容があるか）の否定で判定し、クライアントはメッセージ件数から自前で判定しない。

空でない文脈では、押せば成功するかは決まらない（下の表のとおり境界次第）。そこは従来どおり押した結果の理由（`まだ要約できる古い会話がありません` / `コンテキストはすでに圧縮されています`）で示す。

### 実行できるかどうかは総量では決まらない

自動と手動で条件が違う。

| | トリガ | 条件 |
| --- | --- | --- |
| 自動 | `_checkCompaction()`（ツール完了後の次ターン前 / 新プロンプト前 / overflow 回復） | `contextTokens > contextWindow − reserveTokens`（厳密な不等号）。overflow / length 回復の経路もあるので閾値だけではない |
| 手動 | `session.compact()` | 閾値は見ない。**要約対象メッセージ（または split-turn の prefix）が 1 件以上あるか**だけで決まる |

`reserveTokens` が決めるのは自動圧縮の閾値（`contextWindow − reserveTokens`）だけ。SDK 1.4.0 で要約生成の出力枠は切り離され、モデルの出力上限を基準に、推定入力との合計が `contextWindow` に収まるよう縮小される（SDK 1.5.1 は余白 `max(4,096, ceil(推定入力 × 0.15))` で枠を求め、それが 32,768 未満なら `min(32,768, contextWindow − 推定入力 − 4,096)` に置き換える。下限 1。1.3.x までは `min(floor(0.8 × reserveTokens), model.maxTokens)` で、u7agent の既定 65,536 は枠を 52,428 まで取るために上げた値だった）。そのため既定 65,536 は、いまは閾値を 65,536 ぶん下げる（128,000 のモデルでは 62,464、窓が 65,536 未満のモデルでは常に真）設定としてだけ効く。手動圧縮は閾値を見ないため影響を受けない。

手動のカット位置は「末尾から `keepRecentTokens`（既定 20,000）を推定 tokens で溜めた地点」以上で最も近いメッセージ境界（user / assistant / bash / custom。tool result には落ちない）。その手前が要約され、境界が user メッセージでなければその turn の前半が prefix として別途要約される。

推定は `estimateTokens()` = 文字数 ÷ 4（text / thinking / tool 引数 / tool 結果。画像は 4,800 chars 固定）で、プロバイダ実測の Context ゲージとは別物。`keepRecentTokens = 20000` の実測は次のとおり（`server/test/compaction-cut.test.ts` が SDK 公開の `findCutPoint` で固定する）。

| 会話の形（推定 tokens） | 結果 |
| --- | --- |
| 20,000 ちょうど（5,000 × 4） | 不可（境界が先頭 entry に載り要約対象 0） |
| 20,001（user 1 + assistant 10,000 + user 10,000） | 可（境界が assistant に落ちて split-turn になり、先頭 1 token の prefix のみ要約。削減はほぼ無い） |
| 20,001（user 1 + user 10,000 + user 10,000） | 可（境界が user に落ち、先頭 1 token の履歴要約のみ） |
| 25,000（6,250 × 4 均等） | **不可** |
| 30,000（単一 user メッセージ） | **不可** |
| 40,000（10,000 × 4） | 可（約半分を要約） |
| 80,000（20,000 × 4） | 可（半分以上を要約） |
| 圧縮直後、追加なし | `Already compacted`。追加後も境界次第で `Nothing to compact`（実測: 2k 追加では不可、20k 追加で可） |

つまり **総量では可否を保証できない**（決定するのはメッセージ境界で、role の並びでも変わる）。「実用上 25k〜30k から安定」「削減量 ≒ 推定値 − 20k」とは言えない。Context ゲージや推定値を事前ゲートに使わない（押した結果の理由表示で足りる）。文脈が空のときだけは押しても必ず断られるので、ボタンを無効にする（[押せる条件](#押せる条件)）。

要約そのもののコスト:

- 通常の履歴要約は **1 リクエスト**。出力上限は上の余白の式で縮めた `model.maxTokens`（窓に十分な余裕があれば実質 `model.maxTokens`）。`reserveTokens` は出力枠に効かない
- split-turn の prefix 要約は別リクエストで、出力上限も同じ式。以前の履歴がある split-turn では**最大 2 リクエスト**
- 要約生成の `usage` は `CompactionInfo.usage` に既にある。**UI には出さない**（出すときはこの節に追記する）
- 推定値と実トークンの乖離: 日本語は概ね 1〜2 文字 / token なので実トークンが見積りより大きくなる。ゲージが大きく見える割に圧縮できない / 圧縮後の残りも表示上は 20k より大きくなる前提で扱う

### 進捗と終端の契約

SDK は `compaction_end` を `compact()` の解決**前**に同期で emit する（`_emit` は同期）。listener の中で `emitResync` すると、この時点で `record.compacting` はまだ true なので payload が `status: "compacting"` を再配信してしまう。また排他を先に解除すると、`persist` の await 中に `statusOf` が idle へ戻り、`postMessage` の即時 `startRun` / `updateSettings` / 二重 `compact` / `stop` が割り込んで履歴・保存スナップショット・終端 SSE の順序を壊す。`compaction` の排他は **SDK 実行中と保存待ちの両方**を覆う。

| 場面 | 順序 |
| --- | --- |
| 開始 | `resync` のみ（payload は `status: "compacting"` + `compactionStartedAt`）。client は resync の status から activity（`会話を整理中…`）と runStatus / 開始時刻を導出する（既存の running / queued / error / stopped と同じ流儀）。開始専用の `status` イベントは要らない |
| 成功 | listener は entry を控えて `compaction` を配るだけ（resync は配らない）→ `await session.compact()`（SDK はこの時点で entry を `SessionManager.inMemory` へ append 済み）→ **排他（`compacting` と `compactionStartedAt`）は保存が終わるまで保持したまま** `await persist()`（BFF が JSONL を書く）→ 直後に `record.persistError` をローカル変数へ控える → フラグを解放 → 終端 `resync`（payload の status は実効状態。`compactionStartedAt` は載せない）→ `status`（保存結果で文言を分ける。`コンテキストを圧縮しました（N回目）` / `コンテキストを圧縮しましたが、保存に失敗しました: <マスク済みの理由>`）→ queue があれば 1 回だけ pump |
| 失敗・中止 | listener は何も配らない（履歴が変わらないので `compaction` を配らない）→ `finally` で解放 → **終端 `resync`**（compacting の解除を別タブ・復帰に伝えるため）→ `status`（理由）。entry が append されていないので `persist` は不要 |
| 別タブ / reload / 再接続 | 初期 GET と `resync` の payload（`status` + `compactionStartedAt`）を正とする。同期 POST の応答だけに依存しない |

run の自動圧縮は「失敗・中断では `compaction` も `resync` も配らない」で、これは **run 経路の規約**。手動経路では `compaction` は配らないが、状態解除を伝えるために終端 `resync` を配る。

### ライフサイクル

- `statusOf` は compacting を queue より優先し、`isBusy` に含める。`deleteSession` / `close` / `stop` / `releaseProject` は abort の後に `record.compactionTask` の settle を await してから flush / dispose / status 返却を行う。`releaseProject` は stop の settle 後に所属変更の `resync` を配る
- `compactionTask` は最初の await より前に record へ登録し、task 内で自分自身を await する循環を作らない。完了範囲は「保存・終端 `resync` / `status`・pump の判断・排他の解放まで」
- `closing` 中は終端配信と pump を抑止するが、成功済み entry の保存は行い、task の settle と `flush` を待つ（SDK は `SessionManager.inMemory` なので、保存を飛ばすと entry が失われる）。`deleting` 中は既存の `persist` ガードで保存が no-op になり、終端配信と pump は走らない
- `stop` は `record.session.abort()`（SDK が `abortCompaction()` も呼ぶ）の後に settle を待ち、`compacting` を返さない（queue は既存どおり破棄する）。SDK が entry を append 済み（保存待ち）の段階では圧縮を巻き戻せないので、応答と表示を「中止しました」にしない（成功と保存結果を正とする）
- 圧縮中の `postMessage` は BFF の配送キューへ積む（`queued` を配る。上限は `MAX_QUEUE_DEPTH` と同じで、SDK へ渡した分も数える）。応答は `sendId` を返し、`runId` は圧縮の終端後に開始送信として実行へ割り当てる。`pump` は圧縮中スキップし、終端処理の後に 1 回だけ呼ぶ
- 圧縮中は `updateSettings` も二重 `compact` も 409。run 中・キュー待ち・streaming 中・設定変更中も 409（**idle のみ**）。`session.isIdle === false` も busy として扱う
- sweep は圧縮中の record を外さない

### エラー

SDK 例外は完全一致で分類する。SDK の文言はそのまま配らず、固定の文言へ置き換える。

| SDK の例外 | HTTP | `status` の文言 |
| --- | --- | --- |
| `Nothing to compact (session too small)` | 400 | まだ要約できる古い会話がありません |
| `Already compacted` | 409 | コンテキストはすでに圧縮されています |
| 中止（abort / `Compaction cancelled`） | 409 | 圧縮を中止しました |
| 未知の例外 | 500 | 会話の圧縮に失敗しました |

`Compaction cancelled` はユーザーの stop と extension の cancel の両方で発生し得るため、文字列だけで「ユーザーが中止した」と断定しない（文言は中止扱いに統一する）。未知の 500 は、例外の文字列を応答へ出さず、詳細は BFF のログだけに残す（文字列にはプロバイダのエラー本文が混じり得る）。

保存失敗は「要約生成の失敗」ではなく「**圧縮済みだが保存失敗**」なので:

- 同期 POST は `会話の保存に失敗しました: <マスク済みの理由>` の 500 を返す
- 終端 `status` は `コンテキストを圧縮しましたが、保存に失敗しました: <マスク済みの理由>` を配り、同期 POST を呼んでいない別タブにも同じ内容を伝える
- health の `dirty` にも従来どおり出る

受入条件は「保存に成功したときだけ reload 後も残る。失敗は 500 + dirty」。`setNotify` と同じく、API の成功応答を保存成功とみなさない（[session-files.md](session-files.md)）。

圧縮にはリクエストの signal を繋がない（タブを閉じても継続し、再接続の resync で揃う）。

## コンテキストのクリア

履歴を消さずに、以降の会話だけを新しい文脈にする。サイドバーの「会話履歴をクリア」（履歴ごと削除）と、圧縮（要約で置き換える）のどちらとも違い、**クリアより前の発言と要約はモデルへ渡さず、画面には残す**。操作は入力欄の「＋」メニューで圧縮の隣に置き、3 つの違いを説明行で示す（[ui-layout.md](ui-layout.md#入力欄の主ボタン送信と停止)）。押した時点で、要約も渡さなくなること・要約を作らないため課金されないこと・元に戻せないこと・ファイルと添付が残ることを伝えて確認する。Undo と slash コマンドは持たない（確認で足りる軽さにしたいが、取り消しの状態を持つほどの操作ではない）。

- **方式:** SDK のセッションの現行ブランチを新しい root から始め直し、その root にだけ境界の entry（`custom`）を置く。以前の entry は同じファイルに残る。モデルの入力は現行ブランチから組まれるため、旧本文も旧要約も旧ファイル操作の記録も入らない。`custom` entry 自体はモデルに渡らない。
- **採らなかった案:** 各メッセージへ `context_edit` を追記する方式は、圧縮の要約を context から外せないため、次の圧縮の入力に旧要約が混ざる。投影用と SDK 用で entry 列を二重に持つ方式は、保存が SDK の entry 列をそのまま書くため、短い列で JSONL を書き直して履歴を失う契約を足してしまう。境界を持つ現方式は保存の契約も復元も変えない（再起動後も境界以降だけが context に戻る）。
- **確認と競合:** 確認した時点の履歴末尾（payload の `historyTail`）を要求に載せ、排他を取った後にもサーバーが照合する。確認の間に会話が進んでいれば 409 で再確認させ、新しい発言まで文脈外にしない。実行中・キュー待ち・圧縮中・設定変更中・片付け中も 409。境界の保存が確定するまでは、スキル展開の待ちを含む送信・圧縮・設定変更も 409 にし、保存に失敗したときは境界とタイトルの材料の変更を取り除いて 500 を返す（表示・実行・再起動後の文脈がクリア前に揃う。圧縮のようにライブの結果を残さない）。境界は保存の直列化の中で適用するので、先行の保存だけが境界を書く経路は無い。
- **押せる条件:** 実行中・キュー待ち・圧縮中・送信中・設定変更中でなく、現行の文脈にモデルへ渡る内容（メッセージまたは要約）がある間だけ。可否は payload の `canResetContext` で、クライアントは件数から自前で判定しない。
- **表示:** 境界に「ここから新しいコンテキスト（上の会話はモデルに渡りません）」の区切りを出し、上の発言は薄暗く「コンテキスト外」タグを付ける。「要約済み」と違い、要約が残らないことをタグで区別する。圧縮より前に読み込んだ古いページも、境界の位置から分類し直す（件数ではなく位置で決める。payload と履歴ページは最新の境界の id（`contextResetId`）を載せ、境界が変わった後は、クリア前に要求した古いページを適用しない）。Context ゲージはクリア前の値を引き継がない。0・推定・不明のどれになるかは SDK の値に従う。
- **圧縮との関係:** 過去の圧縮の区切りと通算の回数は残る。現在有効な範囲（「要約済み」の判定）はクリア以降だけで決める。
- **エージェントの定義は今の内容に揃える:** 文脈が空になる時点なら、過去のツール履歴との食い違いも、以前の会話を新しい権限へ持ち込むこともない。そこで、同じエージェントのプロンプト / ツール / スキルを今の定義で作り直す（モデル / Effort は変えない）。カタログから消えたエージェントは以前の定義のまま続ける。反映に失敗してもクリアは取り消さない（履歴の境界は確定済みで、反映だけを後からやり直せる）
- **空文脈の間だけエージェントを選び直せる:** クリア直後はモデルへ渡る内容が無いため、同じ会話のまま別のエージェントへ交代できる（[api-session-state.md](api-session-state.md#patch-apisessionsidagent)）。確認ダイアログには選ばせず、クリア後の入力欄で選び直せることを伝える。交代するとプロンプト / ツール / スキルはその時点の定義で作り直され、次の送信から効く（モデル / Effort は変えない）
- **変えないもの:** 会話の ID と URL、設定、作業フォルダのファイル、添付、使用量の履歴、タイトル。エージェントの ID もクリアでは変えない（直後に別途交代できる）。タイトルは [session-title.md](session-title.md#コンテキストのクリアとの関係) のとおり、自動要約がまだ試行されていない会話に限り、クリア前の依頼を材料から外して次の依頼から要約させる。
- **対象外:** 引き継ぎのメモ・エクスポートは明示操作で全履歴を使う既存の機能のままにする。

DTO は [api-session-state.md](api-session-state.md#get-apisessionsidhistory)、API は [api-session-runtime.md](api-session-runtime.md#post-apisessionsidcontextreset)、保存は [persistence.md](persistence.md#コンテキストのクリアの保存) を正とする。

## 環境変数（検証用）

| 変数 | 説明 |
| --- | --- |
| `PI_COMPACTION_RESERVE_TOKENS` | 自動 compaction を起こす閾値（`contextWindow − reserveTokens`。コンテキストに残す余裕）。未設定・不正値は u7agent の既定 `65536`。要約の出力枠には効かない |
| `PI_COMPACTION_KEEP_RECENT_TOKENS` | compaction 後に context へ残す直近トークン数。未設定・不正値は SDK 既定の `20000` |

## 検証

### 自動テスト（必須）

```bash
cd projects/u7agent
pnpm check   # lint → format:check → 型チェック → テスト → クライアントビルド
```

- `server/test/compaction.test.ts` — auto / 手動の両方を通す。stub の `compact()` で `compaction_start` / `compaction_end` を発火させ、payload（要約の分離・`beforeMessageIndex`・複数回・`firstKeptEntryId` が metadata entry を指す場合・マスク）と SSE イベントを固定する。手動は開始 `resync` → `compaction` → 終端 `resync` → `status` の順序、400 / 409 / 500 の分類、二重 POST・`updateSettings`・`stop` との競合、保存待ちの割り込み、削除中 / close 中の抑止、永続化と保存失敗、キューと pump を固定する。実 API は呼ばない
- `server/test/session-history.test.ts` — 全履歴の投影（`active` / `summarized` / `excluded`、複数回の compaction、`firstKeptEntryId` が metadata entry を指す場合、context_edit の除外、マスク）と、カーソル型ページネーション（重複・欠落なし、不明カーソルの 400、route の limit / 404）を固定する。実 API は呼ばない
- `server/test/context-reset.test.ts` / `server/test/context-reset-sdk.test.ts` — コンテキストのクリア。stub でストアの契約（履歴の保持・再起動後の復元・確認後の競合・保存失敗の巻き戻し・送信との排他・タイトルの材料・分岐）を、実 SDK + 偽プロバイダーで次の入力に旧本文と旧要約が出ないことと、境界を取り除けることを固定する
- `server/test/compaction-cut.test.ts` — SDK 公開の `findCutPoint` / `estimateTokens` で、上表のカット可否を固定する（実 API は呼ばない）
- `client/test/compaction.test.ts` — 区切り / 要約一覧のラベル整形と手動圧縮の確認文言を純関数として固定し、確認してから要求を出す順序をソース走査で固定する（DOM は使わない）
- `client/test/chatToolReducer.test.ts` / `client/test/chatHistoryReducer.test.ts` / `client/test/chatQueueReducer.test.ts` / `client/test/chatRunReducer.test.ts` — `compaction` の取り込み、`resync` からの compacting / 開始時刻 / activity の導出と終端での解除、圧縮中の `queued`、run をまたぐ解除を固定する
- `client/test/historyResync.test.ts` — 全履歴ページと `resync` の整合（取得済みの履歴を消さない、ライブバブルの置き換え、欠落区間の再取得）を固定する。履歴 API の失敗 / 空ページで `payload.messages` へ戻さないこともここで固定する
- `client/test/composerStatus.test.ts` / `client/test/composerSettings.test.ts` / `client/test/sessionActions.test.ts` — ボタンの配置と活性条件、押せないときの理由、同期応答の操作世代ガードを固定する

### 実 API での目視（低コスト・任意）

閾値を意図的に下げれば、コンテキストを埋めずに数円以下で発火できる。入力単価が安く context の大きいモデル（例: $0.14/M input・1M context）なら、閾値 10k tokens で 1 回の発火まで 1 円未満。使うモデルは環境の利用可能モデル（`GET /api/health` の `availableModels`）に合わせる（以下の `<provider>/<id>` はプレースホルダ）。

1. `PI_CODING_AGENT_DIR=/tmp/u7agent-compact-verify` を指定し、普段の `~/.pi/agent` を汚さない。`auth.json` をコピーし、`models.json` に contextWindow の override を書く（例: `providers.<provider>.modelOverrides."<id>".contextWindow = 40000`）
2. 検証用 env で閾値を下げる（例: `PI_COMPACTION_RESERVE_TOKENS=30000` / `PI_COMPACTION_KEEP_RECENT_TOKENS=4000`）。contextWindow を触らない場合は `reserveTokens` だけで閾値を下げる。`pnpm dev` はプロジェクト root の `.env` を読むので、そこへ書くかシェルの環境変数で渡す
3. 設定 → モデル の「利用可能なモデル」で 1 モデルだけ許可し、長文を貼って閾値を越えさせる（10k tokens 程度）
4. 確認: 区切り位置（圧縮前のメッセージが消え、区切りと要約に置き換わる）・要約の折りたたみ・リロード後の保持・2 回目の圧縮（再度長文を貼る）・Context ゲージの推移
5. 手動経路: 会話を数往復させてから圧縮ボタンを押し、区切りが「手動」になり、押している間は状態行が `会話を整理中…` と経過時間を出すことを確認する。要約できる履歴が無いときは押した結果に「まだ要約できる古い会話がありません」が出る
6. 戻し方: 一時ディレクトリを消し、env を外すだけ（`models.json` の override も一時ディレクトリ内なので残らない）

目視の viewport は [ui-layout.md](ui-layout.md) の viewport 表（desktop 1440x900 / portrait 390x844 / landscape 844x390）に従う。確認するのは次の 3 点:

- 長い要約（1 行が長いテキスト）でも区切りと要約一覧が横に溢れない（`break-words` で折り返す）
- singleColumn でも区切りの 1 行が出て、要約が畳まれたままである
- 状態行のゲージ + 圧縮ボタンが 390px と長いモデル名でも切れない（足りなければ組ごと 2 行目へ折り返す）。singleColumn のゲージはバーと割合だけにしてモデル名へ幅を譲り、トークン数はゲージを押して開くパネル（[context-breakdown.md](context-breakdown.md)）に出す。幅 380px 未満では行の Effort も省く。目視は 320px / 393px で、通信モードと PR を出し、使用率を 2 桁と 3 桁にして行う

### 全履歴（圧縮後の遡りと段階読み込み）の目視

圧縮後に区切りの手前の元メッセージが薄暗く残り、「要約済み」タグと境界ラベル（`ここから現在の有効な会話`）が出ることを確認する。保持された圧縮前の発言は通常表示のままで、`excluded`（リトライ / overflow 回復）は「除外」タグになる。上端付近まで戻すと古いページが追加取得され、閲覧位置が飛ばない（DevTools の Network で `GET /api/sessions/<id>/history?before=…` が増える）。リロード後も同じ位置関係で復元される。

長い履歴は `PI_SESSION_STORE/<session-id>/session.jsonl` に合成 entry を追記して作れる（BFF を止めて、header の後に user / assistant（必要なら `toolCall` + `toolResult`）と compaction の行を足し、`parentId` を直前の entry id につなぐ。`firstKeptEntryId` は境界にする message entry の id を指す。`meta.json` の `messageCount` は次に開いたときに書き戻される）。数千メッセージでも最初の GET が最新 50 件（既定 `limit`）だけを返し、DOM ノード数がスクロールしても増え続けないことを確認する。

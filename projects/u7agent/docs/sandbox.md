# ツール実行のサンドボックス分離

作業用ツール（read / bash / edit / write / grep / find / ls）は BFF プロセス内では実行しない。pi SDK の `customTools` で同名の組み込みツールを「サンドボックス実行APIを呼ぶリモート定義」で置き換え、BFF が任意の作業コードを実行する経路を無くす。この分離はコンテナ構成を前提とし、そこでは LLM 認証情報は BFF だけが保持し、サンドボックスのプロセス・環境変数・ファイルシステムには渡らない（ホスト上の別プロセスとして起動する場合は同一ユーザー・同一環境になるため、[残存リスク](#残存リスク)の制約を受ける）。

HTTP 契約と環境変数は [sandbox-api.md](sandbox-api.md)、APIキーのマスクは [secrets.md](secrets.md) を参照する。

## 構成

```
pi SDK (BFF)                       sandbox service (別プロセス / 別コンテナ)
  customTools (remote-tools.ts)         service.ts: 認証とルート登録
   ├ execute() プロキシ  ── Bearer ──▶  POST /v1/tools/:tool/execute (NDJSON)
   ├ onUpdate ◀──── update イベント      tool-execution.ts: SDK 組込みツールをローカル実行
   └ result / error ◀── result / error   POST /v1/executions/:id/cancel
```

- `remote-tools.ts`: ツールのメタデータ（名前・説明・TypeBox スキーマ）はローカルで生成した SDK 組込み定義から借り、`execute` だけを差し替える。grep / find が BFF ローカルで rg / fd を起動しないよう、検索プロセスも含めてすべてサンドボックス側で完結する。`PI_AGENT_TOOLS` に未知のツール名（`powershell` など）を書いたときは設定ミスとして例外にする（エージェント定義の `toolNames` は実効との積でしか効かないため、ここへは渡らない名前が増えても例外経路は増えない。[api-catalog.md](api-catalog.md#ツール許可リスト)）
- `tool-execution.ts`: SDK のローカルツール実装を実ファイルシステムに対して実行し、NDJSON（`start` / `update` / `result` / `error`）で応答する。bash は `exposeSessionEnvironment: false` で生成しセッションメタ変数を子プロセスへ注入しない。さらに `spawnHook` で `PI_SANDBOX_TOKEN` を子プロセスの env から剥がす（サンドボックス内の共有トークンがツール出力へ現れないようにする）
- `client.ts`: ストリームを解釈して SDK の `execute()` 契約（`onUpdate` / 最終結果 / abort）へ写し替える。abort は cancel エンドポイント（専用タイムアウト付き signal で送信。実行IDが判明後）と接続切断の両方でサンドボックスへ伝播し、サンドボックス側は SDK ツールの `AbortSignal` で子プロセスを殺す

## 認証と到達性

- すべての `/v1/*` は `Authorization: Bearer PI_SANDBOX_TOKEN` を要求し、長さを漏らさない定数時間比較で検証する。未認証は 401
- `/healthz` は無認証（Compose healthcheck 用）。ツール実行の情報は含まない
- 実行環境の診断（`GET /v1/runtime/info`）も同じ認証の下に置く。診断の子プロセスは bash ツールの `spawnHook` を通らないため、環境を新規作成し、信頼ディレクトリで解決した絶対パスと固定引数だけを実行し、期限・同時数・出力上限を設ける（[sandbox-api-runtime.md](sandbox-api-runtime.md#検出の安全性と上限)）
- ツール実行APIはホストへ publish しない。BFF ⇄ サンドボックスは専用の内部ネットワークのみで到達する。トークンは BFF とサンドボックスの 2 サービスにのみ渡す（LLM 認証情報とは別の値）。ホスト上の別プロセスで起動する場合は `SANDBOX_HOST=127.0.0.1` を指定する（既定は `0.0.0.0` で LAN へ露出する）
- サンドボックスのツール API は 9418、ユーザーへ見せる serve（サービス）は 8080、エージェントの自己デバッグ用 serve は 18000–18099 に分ける。8080 は publish せず、ブラウザへ公開するのは BFF の 3 本目のリスナー（サービス オリジン）だけにする（以下の運用契約）。BFF は任意ポートの proxy は作らないが、サービス 1 本だけはこのリスナーで受けて `PI_SANDBOX_URL` のホストの 8080 へ転送する。ファイルプレビューは従来どおり BFF が CSP / sandbox 付きで配る（[file-preview.md](file-preview.md)）。
- `PI_SANDBOX_URL` / `PI_SANDBOX_TOKEN` が未設定のとき、BFF はセッション作成を 503 で拒否する（ローカル実行へのフォールバックなし）

## serve（サービス）の公開と起動・停止

エージェントは `0.0.0.0:8080` で人間に見せる Web サーバーを起動する。ツール API の 9418 は公開しない。ブラウザへ公開するのは BFF の 3 本目のリスナー（サービス オリジン）で、BFF が `PI_SANDBOX_URL` のホストの 8080 へ転送する。待受は `PI_SERVICE_LISTEN_PORT`（既定 4319）、ブラウザから見た値は `PI_PREVIEW_PORT`（未設定は待受へ寄せる。公開する配備は `<公開ポート>:<待受ポート>` の対応で公開し、公開ポート側を `PI_PREVIEW_PORT` へ渡す）。health の `previewPort` は後者で、チャットの「サービス」リンクへ渡す（HTTP / 同じ hostname の別ポート）。TLS 終端をリバースプロキシへ置く配備は、ブラウザから見た origin を env `PI_PREVIEW_ORIGIN` へ渡す（health の `serviceOrigin`。設定時は `previewPort` より優先し、リンクと `Location` の書き換えの両方に使う。未設定は現行どおり）。HTML プレビュー用の `filePreviewPort` / `filePreviewOrigin` とは別系統。**UI 上の呼称は「サービス」**（このドキュメントの旧称「成果物」は使わない）。dev（`pnpm dev`）も同じ経路を通り、アプリは 8080 のまま、ブラウザは BFF のサービス リスナーを開く。

- 通常の HTTP レスポンスは `Cache-Control: no-store` へ正規化する（アプリが返した `Cache-Control` / `Expires` は落とす）。あわせて **GET / HEAD の再検証ヘッダ（`If-None-Match` / `If-Modified-Since`）だけは上流へ渡さない**。置き換え先の `Last-Modified` が置き換え元以下・同一のときに 304 が成立し、前のアプリの本文が再利用されるのを防ぐ（`Last-Modified` は URL をまたいで比較できない値。書き込みメソッドの `If-None-Match: *` など前提条件は透過させる）。
- 転送ではメソッド / パス / クエリ / ボディ / ストリーミング / `Range` / `Content-Encoding` を透過し、ホップバイホップ ヘッダ（`Connection` / `Transfer-Encoding` など）は落とす。`Location` が内部ホスト（`u7agent-sandbox:8080` / `127.0.0.1:8080` など）を指すときは、ブラウザから見たオリジンの URL へ直す（`PI_PREVIEW_ORIGIN` があればその origin、無ければリクエスト自身の origin。内部ホストの判定は変えない）。8080 へ到達できないときは短い 502 を返す（稼働中 / 停止中の判定は従来どおりプローブ）。
- 公開枠は全会話で共有の 1 本。BFF は listen ポート（`server/src/preview-port.ts` の `SERVE_LISTEN_PORT` = 8080）へ TCP connect して稼働を判定する。HTTP は叩かない（アプリのロジックを実行せず、副作用も遅延も持ち込まない）。接続できなければ到達不可、500 を返すアプリでも到達可なら稼働中（正常性は見ない）。転送先もこの 8080 固定で、ブラウザから見た `PI_PREVIEW_PORT` は BFF のサービス リスナーのポートを指す。
- **稼働中は「閲覧中の会話のサービスが公開されている」の意味**で、ポートの空き状況ではない。稼働判定の一次情報は常にプローブで、記録は表示と操作権限のためだけに使う（コンテナ再作成後に記録が残っていても「稼働中」と嘘をつかない）。
- 稼働記録は全体で 1 つ。所有者セッション id / 作業ディレクトリ / 起動コマンド / 起動 PID / 起動時刻 / 起動世代を持ち、サンドボックスの作業領域の `<workspace root>/.u7agent/serve/state.json` へ同じ内容を書く（BFF 再起動後はそれを読んで復元する。BFF 単独の再起動では serve プロセスは消えない）。読み書きはサンドボックスの bash 実行経由で行い、BFF は作業領域に触れない。ログは同じ `<appdir>` 配下の `.u7agent/serve/app.log`（公開枠が 1 本なので 1 ファイル）。
- 所有者は「記録と**いま待受しているプロセス**の照合」で決める。照合の根拠は待受ソケットの inode（`/proc/net/tcp` の listen エントリ）で、記録があるだけでは所有者とみなさず、`mine`（閲覧中の会話）/ `other`（他会話）/ `unknown`（記録と一致しない）/ `none`（到達不可）に分ける。**inode の読み取りは状態表示でも行うが、重い fd 走査（`/proc/<pid>/fd` をたどって PID を特定する処理）は必要なときだけ行う**（停止対象の決定と、起動したプロセスが待受を始めたかの判定）。**この走査は bash 実行ではなくサンドボックス service 本体で行う**（`GET /v1/procs/listeners`）: bash 実行は Landlock の ptrace 制限で他ドメインの `/proc/<pid>/fd` を読めない（自分の子孫は読める）ため、制限の外にいる service が代行する。走査は service の 1 プロセスで行い、fd ごとに外部コマンドを起動しない（高負荷時に 15 秒以上かかり、状態取得のタイムアウトと表示のスタックを起こしていた）。
- 起動コマンド（作業ディレクトリ単位の成功実績）はアプリデータの `serve_commands` テーブルへ記録し、同じ作業ディレクトリの他会話でも使える（[persistence.md](persistence.md#アプリデータsqlite)）。推測はせず、実際に serve して到達できたコマンドだけを記録する。
- セッションの引っ越し（[api-session-state.md](api-session-state.md#post-apisessionsidmove)）は稼働中でも許可し、`serve_commands` は移動先の cwd へ付け替える。ただし `.u7agent/serve/state.json` の記録 cwd と稼働中プロセスの cwd inode は移動前に残るため、status の起動コマンドの cwd が実プロセスと食い違い得る（相対パスで動くアプリは継続し、絶対パス前提のアプリは壊れ得る）。これは既知の制限で、移動を 409 で止める案は採らない。
- 起動時の環境変数（作業環境 → 環境変数）は、`POST /v1/tools/bash/execute` の `env` フィールドで渡し、起動したプロセスの子孫へ継承させる。**値は起動スクリプトのコマンド文字列へ埋めない**（base64 化もしない）。解決は起動元の作業フォルダの `cwd` から行い、解決に失敗したら起動しない（[secrets.md](secrets.md#作業フォルダの環境変数)、[sandbox-api.md](sandbox-api.md#post-v1toolstoolexecute)）。サンドボックスの `bash` は子プロセスから `PI_SANDBOX_TOKEN` と master key を剥がす
- 起動・停止・記録の読み書きは既存のサンドボックス実行 API（`POST /v1/tools/bash/execute`）を BFF から呼ぶ（作業領域を触る処理は bash 実行に集め、BFF は作業領域に触れない）。待受ソケットと PID の観測だけは上の `GET /v1/procs/listeners`（読み取り専用）を使う。作業ディレクトリも起動コマンドも base64 で渡し、shell の構文として評価させない（パス中の `$` やバッククォートで起動が壊れない）。**起動したアプリは作業ディレクトリと `/tmp`・ホームのキャッシュの外へ書けない**（起動の writeScope に起動対象の workdir と `<root>/.u7agent/serve` だけを渡し、子孫へ Landlock が継承されるため。ログは `<root>/.u7agent/serve/app.log` に落とす）。成功の境界は「バックグラウンド起動の shell が終わってから、期限（10 秒）までにプローブが到達可になり、**かつ到達した待受プロセスがその起動に由来すること**（起動 PID 自身か、その子孫）を確かめられること」。期限超過した別の起動が遅れて listen しても、それを今回の成功とは扱わない（所有者も実績も更新しない）。到達できたら「いま待受しているプロセス」を正として記録を書き直し、実績を更新する（失敗したコマンドで以前の成功を上書きしない）。失敗・中断でも起動を試みた事実（所有者・起動時刻・PID・ログ）は残す。
- 停止の対象は**常に「いま待受している PID」**で、記録の PID ではない。会話からの停止では、既知所有者（照合が一致）は所有者の会話だけが停止でき、起動元不明のときは誰でも停止できる（誰も止められないサーバーを残さないため）。設定 → ランタイムからは会話の選択に関係なく全体を管理できる（[全体管理の契約](api-sharing.md#ランタイムからの全体管理)）。待受 PID を特定できないときは停止せず、その理由を返す（エージェントへ依頼する導線を案内する）。停止後はプローブで解放を確認してから応答する。
- 起動 / 停止 / 置き換えは BFF 全体で 1 本に直列化し（ロックの実装は `server/src/serial-lock.ts`）、判定と実行をロックの内側で行う。置き換えは確認した値（起動世代 + いま待受しているソケットの inode）と実行時の値を再照合し、不一致は 409 にする（記録を残したまま生の bash で入れ替わった場合も検知する）。同時要求で「両方が到達不可を確認して起動する」状態を作らない。
- **実行状況（`/activity`）からも起動できる**（全体管理の `POST /api/serve/runtime/start`）。閲覧中の会話に依存せず、別スペースの会話も起動できる（`/api/serve/start` は `?spaceId` と `sessionId` の所属一致を要求するため使えない）。ロック・世代照合・エラー分類は会話からの起動と同じ経路を通す。**公開枠が 1 本なので起動は常に置き換えの可能性を持つ**が、確認に現在の起動元とその作業ディレクトリ・起動コマンドを出し、確認してから実行する。確定は最大 10 秒のプローブ待ちなので、起動とオープンを 1 タップにまとめず（上の自動オープンを採らない理由と同じ）、**画面を離れても起動は止めない**（止めるのは明示の停止だけ）。失敗と 409 はその場に出し、自動リトライしない
- 状態の取得は閲覧中の会話から見た値を返し、**BFF の状態取得失敗（プローブ / サンドボックス呼び出しの失敗）と到達不可は別物**として扱う（失敗は 502 / 503、UI はリンクも操作も出さない）。取得は短くキャッシュし、複数タブが同じ結果を使う（起動・停止の直後は必ず捨てる）。
- 起動をこのタブで観測した直後だけ、バーの直下に「開く」の 1 行を出す（singleColumn のみ）。起動元（エージェント / 別タブの GUI / 生の `bash`）はポーリングから区別できないため、文言は 1 つにする。行の条件と遷移は `client/src/lib/servedApp.ts` と `client/test/servedApp.test.ts` が正で、自動で消える時間の上限は持たない（出口は ✕ と状態の変化）。**起動完了後の自動オープンは採らない**: `window.open` / `target="_blank"` はユーザー操作の文脈（transient activation）の中でしか通らず、起動はプローブの完了まで最大 10 秒かかるため、速いときだけ開いて遅いときはブロックされ、無言で失敗して設定が壊れて見える（「起動」と「開く」を 1 タップにまとめるのも同じ理由で不可）。**desktop は行を出さず、既存の「サービス」リンクへ焦点を移す**（バーに行を増やさず、右寄せクラスタの位置も動かさない。移すのはこのタブの GUI 起動が成功したときだけで、入力欄に焦点がある間は動かさない）。
- エージェントには BFF ローカルの `serve` ツール（`start` / `stop` / `status` と、自己検証用の `debug_start` / `debug_stop` / `debug_status`）と組み込みスキル `serve` を渡す。所有者はモデルに申告させず、BFF がツール呼び出し元の会話へ束縛する。起動の作法（`nohup`、`--host 0.0.0.0 --port 8080 --strictPort`、`curl -fsS http://127.0.0.1:8080/` での検証、ログの見方）は system prompt ではなくそのスキルが持つ（[api-catalog.md](api-catalog.md#組み込みスキル)）。
- エージェントが生の `bash` で起動した場合は所有者と起動コマンドが残らず、到達可でも「起動元不明」として表示する（禁止はしない。待受 PID の照合で誤表示は避ける）。
- 別タブのサービスはファイルプレビューの CSP / iframe sandbox を継承しない。自身の HTTP API は使え、ネットワーク通信も可能。BFF へのブラウザ書き込みは [Origin / CSRF 対策](api.md#ブラウザからの書き込みorigin--csrf-対策)で拒否する。
- サービス オリジンは WebSocket（Vite の HMR など）も同じ 8080 へ転送する。ハンドシェイクの `Host` は転送先のものに直し、`Origin` と `Sec-WebSocket-*` を渡す。HTTP 用のキャッシュ正規化は行わない。上流がハンドシェイクを拒否した場合はステータスだけを返して閉じる。ハンドシェイクが完了しない接続や、通信のない接続はタイムアウトで閉じる。[一時共有](service-tunnel.md#websocket)では、専用ゲートが共有期限と公開対象を確認してから同じ方法で転送する。
- **WebSocket にも認証はない。** 別サイトのページからも接続を試みられるため、`Origin` を受け入れるかどうかはアプリで判断する。
- localStorage はアプリ・HTML プレビューとは分離されるが、serve 枠を入れ替えても同じオリジンの保存領域を共有する。Cookie はポートでは分離されない。HTTP の LAN IP では secure context が必要なブラウザ API は利用できない。**クリップボードも同じで `navigator.clipboard` が生えない**ため、コピーは `document.execCommand("copy")` の経路へ落ちる。WebKit の execCommand は「実 selection」と「viewport 内に描画された要素」を必要とし、`readonly` が要る Safari 15 以前と editable が要る新しい WebKit で条件が違う（画面外の `left: -9999px` と `display: none` は選択が作られない）ため、editable な textarea → readonly な textarea → contenteditable の順に試し、どれも通らなければ試した内訳を画面の通知に出す（[コピー](file-preview.md#コピー)）
- 無認証の LAN 公開面が 1 つ増える。信頼する閉域 LAN 内のみで使い、外部公開しない。LAN / WSL2 の別端末からはサービス オリジンのポート（dev は `PI_SERVICE_LISTEN_PORT` の 4319、公開する配備は `PI_PREVIEW_PORT`）の到達（必要なら portproxy）も用意する。dev の 8080 が既に使われていると serve できない。固定枠を変える回避機能は作らない。
- **デバッグ用 serve は公開枠と別系統**。エージェントの自己検証は `serve` ツールの `debug_start` / `debug_stop` / `debug_status` で行い、`127.0.0.1` の固定レンジ `18000–18099`（`server/src/serve.ts` の `DEBUG_SERVE_PORT_FROM` / `DEBUG_SERVE_PORT_TO`。4 桁 = ユーザー閲覧用、5 桁 = エージェント内部用の境界を将来も保つ）から会話ごとに 1 本だけ採番する。公開枠とはロックも観測キャッシュも共有せず、デバッグの起動は公開枠の待受を置き換えない。lease は BFF のメモリだけに持ち（再起動では復元しない）、`serve_commands`（GUI の起動実績）は更新しないので、デバッグで成功したコマンドは GUI の起動候補にならない。
- デバッグ用の起動は公開枠と同じ機構（`launchScript` / `writeScope` / `resolveServiceEnv`）を使い、待受の確認だけが違う: コンテナ構成では BFF から `127.0.0.1` へ TCP connect できないため、`GET /v1/procs/listeners` の走査で inode の有無をポーリングし、待受が現れたら fd 走査を 1 回だけ呼んで起動由来（起動 PID 自身かその子孫）を照合する。**`127.0.0.1` 以外へ bind した待受が 1 つでもあれば起動失敗**とし、照合できたプロセスだけを停止して lease を破棄する（理由とログのパスをエラー本文に含める）。ポートは起動スクリプト内で `U7AGENT_DEBUG_PORT` として export し（`U7AGENT_` は予約接頭辞なので `env` フィールドからは注入できない）、ログは `.u7agent/serve/debug/<port>.log` へ起動のたびに truncate して出す（停止後も残す。ファイル数はレンジ幅で bounded）。待受の無い lease は次の `debug_start` / `debug_status` で掃除し、**待受ソケットが入れ替わっただけ（dev サーバーの再起動など）の lease は捨てない**（捨てると起動ツリーとの照合が効かず、会話からの停止と削除の回収ができなくなる。一覧は起動元の表示だけを落とす）。レンジが満杯なら起動せずに 設定 → ランタイム の一覧からの回収を案内する。
- デバッグ用の停止対象は公開枠と同じく「いまそのポートで待受している PID」で、kill の前に走査で PID と開始時刻を取り直し、lease または起動 PID との照合が取れたときだけ実行する（dev はサンドボックスがホストの別プロセスで `/proc` を共有するため、レンジ内の無関係なプロセスを殺さない）。解放の確認も単一ポートの走査で inode が空になったことによる。会話からの停止は lease の会話だけができ（他会話の lease は 403）、lease の無い待受は誰でも止められる（設定 → ランタイム からの強制停止は所有者を問わず、呼び出し元が指定したレンジ内のポートを対象にする）。**会話削除とスペース削除はその会話のデバッグも停止するが、停止に失敗しても削除は成功として返す**（理由は BFF のログへ残し、回収は 設定 → ランタイム から行う。削除後に会話ストアから workdir を引かないため、判定は lease の sessionId だけで行う）。サンドボックス未設定でも削除は巻き込まない。run の終了・abort では停止しない。
- 動いているサービスを期限つきで外へ見せるときは、開始のたびに BFF が `127.0.0.1` の一時ポートへ立てるゲートを `cloudflared` の向き先にし、既存の転送（この節の 8080 へのプロキシ）をそのまま通す。ゲートと期限の契約は [service-tunnel.md](service-tunnel.md#ゲート)
- コンテナ停止・再作成で serve プロセスは消え、デバッグ用の lease も BFF の再起動とともに失われる（残った待受は追跡外になり、ポートだけを一覧に出す）。自動復旧 / 自動再起動 / エラー時の自動再調査は持たない（UI は状態を出すだけで、勝手に起動し直さない）。ユーザーへ見せる公開枠は 8080 の 1 本のままで、会話ごとの公開ポートとユーザー向けの別ポート公開は対象外（内部デバッグだけが 18000 帯を使う）。

## パスと並行実行

- BFF のワークスペース root（`PI_APP_CWD=/workspace`）とサンドボックスの作業領域 root（`PI_SANDBOX_CWD=/workspace`）を同じコンテナ内パスに揃え、パス変換なしでサンドボックス側へ解決させる。セッションごとの作業ディレクトリは root 相対で渡し、サンドボックスが root と結合して実パスにする（[working-directory.md](working-directory.md)）。作業領域の永続マウントはサンドボックスだけへ付け、BFF には付けない
- `..` の適用順はカーネル（symlink を辿ってから `..`）に合わせ、lexical な畳み込みはしない。サンドボックスのパス検証（`server/src/sandbox/fs-path.ts`）は realpath で解決した実パスを、`server/src/path-strings.ts` のパス内包判定へ渡す
- **bash とその子プロセスは Landlock でファイルの作成・書き込み・削除・rename・truncate を制限する**。許可 root は実行ごとにサンドボックスが組み立て、pi SDK の `BashToolOptions.shellPath` に渡したラッパー（`u7agent-landlock`）が `PR_SET_NO_NEW_PRIVS` → `landlock_restrict_self` → `exec` する。結果は許可 root の外側で `EACCES`（HTTP 400 ではない）になり、リダイレクト・`cp`・`mv` も同じ。子プロセスへ継承されるため、bash から起動したサーバーやビルドも同じ制限の下で動く
  - エージェントの bash の許可 root（基準集合）は実行 cwd（realpath）・`<root>/.agents/skills`・`/tmp`・ホーム配下のキャッシュ（`~/.cache` / `~/.npm` / `~/.local/share/pnpm`）・`/dev/null` と `/dev/shm`。読み取りは制限しない（Landlock の read 権利は扱わない）
  - BFF 内部で走らせる bash（serve の観測・記録・起動・停止）は要求 cwd から基準集合を導出せず、呼び出し側が渡した `writeScope`（root 相対）だけを要求由来の root にする。固定の `/tmp` とキャッシュ、デバイスファイルは全実行で共通
  - ラッパーは許可 root の外の固定パス（イメージは `/usr/local/bin`、dev は `$HOME/.local/libexec/u7agent`）に置き、PATH ではなく実体（realpath）を確認してから使う。見つからない / カーネルが Landlock に対応しない / ABI 4 未満では**bash を実行しない**（fail-closed）。`bash` の実行は 200 の `error` イベントで理由を返し、サービス自体は起動して診断（設定 → ランタイム の環境タブ）で理由を見られる
  - Landlock は存在するパスにしか rule を付けられない。無ければ作ってよいと宣言された root（`<root>/.agents/skills`、`<root>/.u7agent/serve`、ホームのキャッシュ）だけを mkdir してから rule を追加し、要求由来のパスは作らない
  - 権利は ABI に応じて決める（ABI 4 未満は実行しない）。`LANDLOCK_ACCESS_FS_TRUNCATE` は ABI 3、`LANDLOCK_ACCESS_FS_REFER` は ABI 2 で追加された。ディレクトリ以外のパス（`/dev/null`）にはディレクトリ向けの権利を渡さない（`LANDLOCK_ACCESS_FS_MAKE_*` を渡すと `landlock_add_rule` が `EINVAL` になる）
- `write` / `edit` はセッションの作業ディレクトリと `<root>/.agents/skills` の内側だけに書ける。判定は SDK が解決した絶対パスを `resolve()` で `..` まで畳んだうえで行うが、**実在する候補は `realpath` で解決した実パスと許可 root の実パスを比較する**ため、cwd 内に置いた外部向け symlink 経由の脱出も拒否する（root 内を指す symlink は通す）。**許可 root の実パスは判定のたびに解決し直す**（未作成の root を祖先で固定すると、後から symlink に置き換えられたときに root 外を通してしまう）。拒否は 200 の `error` イベントで返す（HTTP 400 の JSON ラッパーをモデルに見せない）。`read` / `grep` / `find` / `ls` は制限しない（[working-directory.md](working-directory.md#write--edit-の書き込み範囲)）
- 実行は toolCallId / executionId 単位で独立し、複数セッションの並行実行でも要求と出力が混線しない。ブラウザ切断はランに影響せず、明示停止（`POST /stop` → `session.abort()`）だけが対象のツール実行を中断する

## Git identity

エージェントの bash の commit が、未設定の端末で `user@host` の仮 identity になる事故を減らす。設定 → Git（`/settings/git`）の `user.name` / `user.email` をアプリ DB に 1 行だけ持ち、サンドボックスの global gitconfig へ bash の実行ごとに写す。

- BFF は `POST /v1/tools/:tool/execute` の `gitConfig` に identity か `null` を入れて送る（未設定・DB 読取失敗は `null`）。`null` は「何もしない」ではなく「`useConfigOnly` だけの config を使う」を意味し、DB 障害で古い identity を使い回さない。
- サンドボックスは `~/.config/u7agent/gitconfig`（`HOME` は `os.homedir()`）を固定パスとして temp + rename で原子的に書き、`[user]` の `name` / `email` と `useConfigOnly = true` だけを持つ。内容が同じなら書かないが、比較の前にも親の `lstat` を通す。
- 置き場所はワークスペース root と全 Landlock write root の外側でなければならず、親ディレクトリ（`~/.config` / `~/.config/u7agent`）と既存ファイルが symlink なら書かない。これでエージェントの `git config --global` は `EACCES` になり、アプリの config を書き換えられない。書込は実行ごとに直列化し、起動時の `useConfigOnly` が最初の exec の identity を上書きしない。
- `gitConfig` がある bash だけ、注入 env から予約名を落として `GIT_CONFIG_GLOBAL` と `GIT_CONFIG_NOSYSTEM=1` を足す。`GIT_SSH_COMMAND` / `GIT_SSL_CAINFO` / `GIT_TERMINAL_PROMPT` / `GIT_PROXY_COMMAND` は予約しない。`gitConfig` の無い実行（serve の起動・停止や、identity を注入できない実行）は従来どおりで、既存の環境変数を剥がさない。
- 準備に失敗したときは `gitConfig` 付きの bash だけを fail-closed にし、read / write / serve / ファイル API は動かす。失敗理由と解決パスは `GET /v1/runtime/info` に常時出し、権限を直した後の次 exec で再準備する（再起動不要）。
- `GIT_CONFIG_NOSYSTEM=1` は system config の `user.*` を落とすが、`safe.directory` の供給源も落とす。cwd ごとに `git -C <cwd> rev-parse` を 1 回だけ打って `dubious ownership` を検出し、runtime info の `gitConfig.ownershipWarnings` に出す。**system config の `safe.directory` に依存していた配備は、workspace の所有ユーザーをサンドボックスの実行ユーザーへ `chown` する。**
- 優先順位: repo local の `.git/config` が最優先。セッション固有の `.gitconfig` を使うコマンドは `GIT_CONFIG_GLOBAL` を明示的に上書きする（明示設定なので許容）。ホストの `~/.gitconfig` は読まれない。`serve` で起動するアプリの git と、BFF のホスト `~/.gitconfig` は変えない。
- この機能が消すのは「黙って仮 identity になる事故」だけで、明示的な捏造（repo local / `-c` / `GIT_AUTHOR_*` / `GIT_COMMITTER_*`）は防がない。エージェントの system prompt でも捏造を禁じるが、強制は git の設定に閉じる（wrapper / hook による完全強制は非ゴール）。
- BFF の API 認証は既存の全体課題で、この機能の対象外。**サンドボックスから BFF に到達できる配備では、この設定 API が全会話の identity を変える直接のバイパスになる。** defense-in-depth として、`PUT` / `DELETE /api/settings/git` だけ `Origin` か `Sec-Fetch-Site: same-origin` を要求する（認証ではない）。
- 旧 sandbox は `git-config-v1` capability を返さない。BFF はその不一致を runtime diagnostics に出し、bash は止めない。`gitConfig` を送らない実行（serve の起動・停止）でも、sandbox は従来どおり動く。

## 外向き TCP の制限

`bash` の子プロセスは、Landlock ABI 4 の `LANDLOCK_ACCESS_NET_CONNECT_TCP` により、**接続先ポート**を許可リストへ限定される。アドレスでは絞れない（カーネルの制約）ため、許可したポートは宛先を問わず開く。

- 許可: `443`（npm / PyPI / GitHub などの HTTPS）、`8080`（`serve`）、`18000-18099`（`serve` の debug）、`18100-18199`（同梱ブラウザの待受）
- 80 は許可しない。クラウドメタデータ（`169.254.169.254:80`）も同時に塞がる
- `BIND_TCP` は扱わない。ローカルサーバーの listen を壊さないため
- UDP は対象外。DNS は UDP で通り、TCP の DNS（fallback）は許可外なので拒否される
- ラッパーへは `U7AGENT_LANDLOCK_NET_PORTS` で渡す。**未設定は net を扱わない**（ラッパーを単独で呼ぶ経路との互換）、**空文字は扱うが許可 0 件**（すべての connect を拒否）、**不正値は fail-closed**（exec しない）。サンドボックス service は exec のたびに必ず値を注入する
- `U7AGENT_LANDLOCK_READ_ROOTS` を渡すと、読み取りもそのパスと書き込みの許可 root に限る。使うのは [GitHub 中継](github-relay.md#git-の実行)の git だけで、未設定のエージェントの bash では読み取りを制限しない
- 許可ポートを組み立てるのは BFF ではなくサンドボックス service（`server/src/sandbox/landlock.ts` の `landlockRulesEnv`）
- 同梱ブラウザは deny-all proxy と fixture を `listen(0)` ではなく呼び出しごとの予約ポート（`18100-18199`）で待ち受ける（`server/src/browser/ports.ts`）。待受がレンジの外に出ると、Chromium 自身の loopback 接続が `EACCES` になる
- エージェントには `appendSystemPrompt` で「ローカルサーバーは 8080 か 18000-18099 を使う」と伝える

### セッション単位の egress ポリシー（承認）

443 は全宛先に開くため、モデルは任意の HTTPS サイトを読める。会話ごとの承認でこれを絞れる。

- 環境のポリシーは env `PI_SANDBOX_NETWORK_POLICY` の `allow` / `ask` / `deny`。**既定は `allow`**（承認の UI を持たない経路で `bash` の HTTPS が黙って止まるのを避ける）
- **会話の通信モード（確認 `ask` / 自動 `auto`）は、環境が `ask` のときだけ効く**。`allow` / `deny` は運用者の固定値で、会話からは変えられない（切替も出さない）。自動は承認なしで 443 を開き、確認は次項以降の承認に従う
- モードは会話の meta に保存し、停止・再起動でも残る（承認の記録とは違い、利用者が明示した設定のため）。初期値はエージェント定義の `networkApproval`、未設定は確認。分岐は親の値を引き継ぎ、エージェントの交代では変えない
- 切替は実行中でもでき、次の exec から効く。自動へ変えると待機中の通信の承認は許可として進み、確認へ戻すと以前の承認も失効する
- **自動の対象は通信だけ**。静的成果物の公開（`publish_static_content`）は自動でも毎回確認する。外へ出した成果物は取り消せないため
- 自動では全ホストの 443 に出られ、同じネットワークの HTTPS サービスにも届く。読み込んだ内容の指示による持ち出しも防げないため、既定にはしない
- `ask` は**未承認の間だけ 443 を許可ポートから外す**。承認は会話（SDK のセッション id）単位で、BFF のメモリにだけ置く。DB に保存せず、会話をまたがない
- `deny` は承認しても開かない
- **承認ツールはエージェントの許可リストで外せず、`bash` を使える会話に必ず付ける**。承認を求める手段だけが外れると、443 が閉じたまま開けず、モデルが回線の問題と誤解するため。ツールの一覧にも載せない
- 443 を閉じて実行した `bash` の出力が接続の失敗に見えるときは、BFF が結果の末尾へ「ポリシーで閉じている」ことと承認の求め方を足す。curl は権限エラーを `Could not connect to server` としか出さないため。判定は出力の文言なので、拾えない形式の失敗は残る
- 承認は `request_network_access(host, reason)` で求める。質問文と「許可 / 拒否」の 2 択は BFF が固定し、モデルには接続先（`host`）と説明文（`reason`）だけを書かせる。カードは `ask_user` と同じものを使い、見出しと理由を分けて接続先をチップに出す
- 承認の記録は `SessionStore` が回答の受理時に行う。ツールの戻り値や選択肢のラベル文字列からは確定しない
- **拒否は接続先（ホスト）単位**で記録する。同じ接続先への再要求は、新しい user メッセージがモデルへ注入されるまで**カードを出さずに断る**（プロンプトの指示に頼らず BFF が決める）。別のホストは新しい確認としてカードを出す
- 解錠に使う世代は、BFF が観測した user メッセージの注入回数（開始送信と実行中の追加入力を等しく数える）。自動再試行は user を注入しないため解錠しない。停止でも拒否の記録は消さない（停止後の run は新しい入力から始まる）。承認・会話削除・sweep で記録を捨てる
- 世代は record ではなく `SessionStore` が会話 ID ごとに持つ。引き継ぎ（`move`）や `resolve` で record が作り直されても巻き戻さず、古い拒否が復活しないようにするため
- 接続先を特定できない要求（`host` 未指定で `reason` にドメインも無い）はカードを出さず、「`host` を書いて再呼び出し」と返す。何を許可するか分からないカードを作らず、未知のホストの拒否も記録しない
- 待機を登録しなかった要求（拒否済み / 接続先不明 / `allow` / `deny`）は、ライブ配信にも履歴にもカードを残さない。ツールの結果に印（`notAsked`）を付け、投影は引数からカードを復元しない
- **拒否済みのカードからは、モデルを介さずに許可へ変えられる**（`POST /api/sessions/:id/network-access/approve`）。押すと BFF の承認を立て、その接続先の拒否記録だけを消す。承認は会話単位（443 全体）なので、UI には開く範囲を明示する
- 承認済みの会話では `request_network_access` はカードを出さず、「許可済み・同じ操作を再実行」と返す。承認は停止・会話削除・sweep で戻るので、押した後も失敗済みの exec は自動では再実行しない（クライアントが再実行の要否を出す）
- 承認の実効状態は会話 payload の `networkAccess`（`{ mode, approved, approval? }`）に載せる。拒否済みカードの導線の可否と、押した後の表示を全クライアントで揃えるため
- abort（停止）と会話削除で未承認へ戻す。`investigate` の子は親と別のセッション id を持つため、親の承認を継承しない。自動は会話の設定なので子にも効く
- 8080 / 18000-18099 / 18100-18199 は承認と無関係に許可する。ローカルサーバーの確認と同梱ブラウザを承認待ちで止めないため
- BFF は exec ごとに `networkAccess`（`true` / `false`）をサンドボックスへ送る。サンドボックスは定義のキャッシュへ焼き込まず、`networkAccess` が付いた実行ではキャッシュを使わない
- 旧 sandbox は `egress-policy-v1` capability を返さない。BFF はその不一致を runtime diagnostics に出し、bash は止めない（承認と拒否は効かない）

## 配布イメージと起動契約

- イメージは BFF とサンドボックスで共用し、`command` だけ差し替える（`node --import tsx src/sandbox/index.ts`）。CD（`final` ステージ）の単一イメージ前提を維持する
- イメージには bash / git / ripgrep / fd を事前搭載する。ripgrep・fd はサンドボックス内で必要。fd は pi SDK の find ツールが渡す `--no-require-git`（fd 9.0 で追加）を満たす必要があり、apt の fd-find はベースイメージの追随で要件を割る版（bookworm は 8.6.0）に戻り得るため、`scripts/install-fd.mjs` でリリースバイナリ（sha256 固定）を `test` / `final` の両ステージへ入れる（trixie の fd-find は 10.2.0 で条件を満たすが、取得方式は変えていない）
- **Landlock ラッパー（`scripts/landlock-exec.py` → イメージの `/usr/local/bin/u7agent-landlock`）を同梱する**。bash はこのラッパー経由でしか起動せず、ラッパーを解決できなければ実行しない。Python 実装なので `python3` が要る（`final` は既存の apt のもの）。dev は `pnpm dev` が `$HOME/.local/libexec/u7agent` へ、`/bin/sh` の入口（`u7agent-landlock`）と python の本体（`u7agent-landlock.py`）の 2 ファイルで配置する（許可 root の外に置き、エージェント自身に書き換えられないようにするため。単体でフォークを起こすときは `node scripts/install-landlock.mjs`）
- ラッパーの前提は **Linux かつ Landlock ABI 4 以上（カーネル 6.7 以上）**と、Landlock の syscall を通す **Docker 24 以上**（既定 seccomp profile）。`test` ステージにも python3 とラッパーを入れ、ビルド時に `--abi`、「許可 root の外への書き込みが拒否されること」、「許可外ポートへの connect が `EACCES` になること」を probe する（テストの skip に頼らずビルドを失敗させる）。`final` には probe を置かない
- HTTP 取得とアセット検証用に curl / jq / file / unzip / xz / zip も入れる。curl を正規手段にして `node -e` のワンライナー fetch へ迂回させないのが目的で、この一覧は `server/src/session-prompt.ts` の `appendSystemPrompt` が名指しする。apt 行から落ちた場合は `final` ステージの `command -v` 検査でビルドが失敗する
- Python は 3.13 系（ベースイメージ trixie の apt `python3`。実測 3.13.5）と uv（`ghcr.io/astral-sh/uv:0.12.18` から `/uv` / `/uvx` を COPY）を入れる。`python3-pip` は入れない — pip が要るのは `uv venv --seed` か `python3 -m venv` の ensurepip だけで、uv の経路は `uv pip install --python .venv/bin/python` で完結する。`command -v` 検査は uv を COPY した後の apt の RUN にあり、`python3` と `uv` も見る
- Python の依存は**作業ディレクトリ直下の `.venv`** に入れる。イメージ内の `/home/node` はコンテナのレイヤに属し、永続マウントは `/workspace`（と会話ストア）にしかないため、`~/.local` や `uv tool` の既定先に置いた依存は再作成で消える。`.venv` は作成時の絶対パスを内部に持つので、同じイメージ・同じマウント先・同じ絶対パスなら再作成後もそのまま使える（`uv venv` の既定は system Python を使い、`pyvenv.cfg` の `home` は apt の `/usr/bin` を指す）。`--target` / `--prefix` を作業ディレクトリ内で使うことは方針として防いでいないが、`~/.local` 全体（`uv tool` の既定先を含む）は Landlock の許可 root の外なので bash の子プロセスからは書けない（pnpm 用の `~/.local/share/pnpm` だけを許可している。[残存リスク](#残存リスク)）
- サンドボックスは非rootの `node` ユーザー（UID/GID 1000）で動く。ホスト側の永続領域実パス・所有権・Compose 構成はデプロイ側リポジトリ（self-hosted-runner）で管理する（[persistence.md](persistence.md)）
- **ヘッドレスブラウザ（Playwright の chromium-headless-shell + ドライバ + apt 依存 + 日本語 / 絵文字フォント）を同梱する**。エージェントが `apt` やホームのキャッシュへ手作業でブラウザを揃えなくても、固定版のブラウザをサンドボックスの `bash` から使えるようにするため。同梱物・入口・外部到達の境界・保証しないことは [browser.md](browser.md) を正とする（apt 依存とフォントは `browser-libs` ステージ、`/ms-playwright` は `browser` ステージで作り、`test` / `final` が継承する）
- **LibreOffice Calc（`soffice`）と poppler-utils、日本語フォント（Noto CJK）を `final` ステージにだけ同梱する**。エージェントが Excel ブックの数式を再計算し、印刷ページを PNG にして見た目を確かめられるようにするため。生の `soffice` は Landlock 下で動かないので、入口 `u7agent-office` 経由にする。同梱物・出力の契約・停止時の回収・保証しないことは [office.md](office.md) を正とする（`test` ステージには入れず、入口の契約は偽の `soffice` で検査する）

## 残存リスク

- 転送はバッファせずストリームで返すが、大きいファイルや長時間の SSE では BFF 経由のオーバーヘッドが乗る
- この変更より前にブラウザへ保存された古い本文は、URL が同じである限り初回だけヒューリスティック鮮度で再利用され得る（リロードで解消する。URL をアプリごとに分ける案は公開枠の分割と同じ大きさで対象外）。サービス オリジンは共有のままなので、アプリ間で `localStorage` も共有され続ける
- サービス オリジンを公開するにはデプロイ側の変更が要る。公開ポートをサンドボックスの 8080 ではなく BFF のサービス リスナーへ向け、その値を `PI_PREVIEW_PORT` に渡す。TLS 終端を挟む配備は、公開ポートの代わりに公開オリジンを `PI_PREVIEW_ORIGIN` へ渡す。Compose 構成の正本はデプロイ側リポジトリにある（[persistence.md](persistence.md)）
- 非rootコンテナ・別プロセスは完全な隔離ではない。同一ユーザーのサンドボックス内では会話間のセキュリティ分離はなく、ファイル・ポート・Git の共有情報は競合し得る
- ホスト上の別プロセスとして起動したサンドボックスは BFF と同一ユーザー・同一環境になる。親シェルから export した APIキーは継承され、同一ユーザーが読める認証ファイル（`~/.pi/agent/auth.json` など）も読める。この構成の分離はプロセス分離であり、コンテナ分離ではない（`U7AGENT_SECRET_MASTER_KEY` も親シェルから継承するが、`bash` の子プロセスからは剥がす）
- 外向きの通信は **TCP の接続先ポートだけ**を制限する（[外向き TCP の制限](#外向き-tcp-の制限)）。UDP は対象外で、DNS トンネルと QUIC による迂回は残る。許可したポート（443 / 8080 / 18000-18099 / 18100-18199）は全宛先に開くため、そのポートで待ち受ける内部サービスには届く
- リソース上限（CPU / メモリ / ディスク / プロセス数）はデプロイ側の運用に委ねる
- ユーザーが作業領域へ置いたファイルの内容はツールから読める。認証情報を作業領域へ置かない運用とする
- `write` / `edit` の許可場所はファイルツールのポリシーだが、bash 側は Landlock で強制される。旧形式の分岐どうしは cwd を共有するため互いのファイルは壊せ、`/tmp` と `/dev/shm` も全セッション共有。読み取りは制限しないため、プロンプトインジェクションによる既存ファイルの持ち出しは残る
- Landlock は `chmod` / `chown` / `utime` / `setxattr` を制限できない（カーネルドキュメントの limitations）。許可 root の外でもファイル属性は変更できるため、**内容の作成・変更・削除・rename・truncate までが保証**で、作業ディレクトリの外の破壊を完全には防げない。同じ理由で `flock` / `stat` / `chdir` も制限しない
- Landlock のない環境（Linux 6.7 未満、macOS、ラッパー未配置）では `bash` を実行できない（fail-closed）。dev は同一ユーザーで動くため、`~/.cache` / `~/.npm` の許可は開発者本人の実キャッシュへの書き込み許可になる。`pnpm dev` で検証するときは `PI_SESSION_STORE` を設定し、既定スペースの cwd が root になる縮退（root 全体が許可される）を避ける（[working-directory.md](working-directory.md#write--edit-の書き込み範囲)）
- ABI 4（Linux 6.8）では device ioctl が対象外（ABI 5 で追加）
- bash ツールの出力が切り詰められた場合、フル出力はサンドボックス内の一時ファイルへ書かれる。ファイル自体はマスクされないが、それを読むツール出力はマスクされる（[secrets.md](secrets.md)）

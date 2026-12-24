# セッションの作業ディレクトリ

会話ごとの作業ディレクトリ（cwd）の決め方と、書き込みを閉じ込める範囲の契約。cwd の正規化は `server/src/workspace-cwd.ts`、配置は `server/src/app-paths.ts` と `server/src/sessions.ts` が持つ。

## セッション cwd

会話は、作成時に自分専用のスクラッチを作業ディレクトリとして持つ（既定スペースは `<root>/<appdir>/sessions/<id>`。`<appdir>` は現 `.u7agent`。置き場は [session-files.md](session-files.md#スペースごとの配置)）。SDK セッションの cwd・ツールのパス解決の起点・write / edit の書き込み範囲・ファイル画面（`SessionPayload.cwd`）の root を同じ値に揃える。作業ディレクトリを後から選び直す API は無く、リポジトリを扱うときは会話の作業ディレクトリの中へ checkout する。

- `cwd` はワークスペース root 相対のパスで扱う（絶対パスで保存するとマウント先の変更で壊れる）。正規化では絶対パスと `..` を字句的に畳まず拒否する（[sandbox.md](sandbox.md) のパス解決と同じ方針）
- 添付ファイルは所属スペースの添付置き場に置き、作業ディレクトリには混ぜない。モデルへは注記で絶対パスを渡し、ファイル画面には出ない（[session-files.md](session-files.md#添付ファイルチャットからのアップロード)）
- 分岐は親のスクラッチを子の id の置き場へ複製して独立する。旧形式で `workdirOwner` を持つ会話だけが親のスクラッチを共有する（消えたフォルダは空を作らず 409。[session-files.md](session-files.md#分岐した会話の作業フォルダと添付)）
- 会話の永続化が無効（`PI_SESSION_STORE` 未設定・テスト）な既定スペースでは root を cwd にする縮退（作業フォルダの存在確認・作成・保存をしない）に入る。追加スペースは永続化なしでもスクラッチを作る

### 過去のプロジェクト会話

以前は、ワークスペース内のディレクトリを「プロジェクト」として登録し、複数の会話で同じ作業ディレクトリを使えた。登録と作成の入口は廃止したが、その頃の会話は会話ストアの meta に `projectCwd` を持ち、**いまもそのディレクトリを cwd として開く**（スクラッチへ切り替えると、ファイルが消えたように見えるため）。ディレクトリもファイルも消さず、設定 → ファイル（`/settings/files`）からも見える。

- 同じ `projectCwd` の会話は作業ディレクトリを共有し、互いのファイルを上書きし得る。一覧（`SessionSummary`）は `projectCwd` を返し、画面は同じ値の会話を兄弟として実行中かを見る
- 開くときにディレクトリは作らない。分岐した子も `projectCwd` を写して同じディレクトリを共有する
- 別スペースへの引き継ぎ・作業フォルダ全体の共有・会話と一緒のフォルダ削除は、他の会話のファイルに波及するため断る
- ディレクトリ内の `.agents/skills` は探索しない。使うスキルは共通スキルの置き場へ移す（[persistence.md](persistence.md#スキルの扱い)）

## write / edit の書き込み範囲

`write` / `edit` は、そのセッションの作業ディレクトリ（`record.workdir`）配下と、共通スキル置き場 `<root>/.agents/skills` 配下にだけ書ける。モデルが workspace root を指す絶対パスで `write` を呼んでも、ファイル画面の root（`SessionPayload.cwd`）の外には作らない。許可 root は次の 3 つ。

- 実行 cwd（リクエストの `cwd` をサンドボックスが realpath で解決した実パス。相対パスの解決先）
- 要求 cwd の lexical 形（`resolve(PI_SANDBOX_CWD, リクエスト cwd)`）。workspace root や作業ディレクトリが symlink のとき、system prompt に出る `Current working directory` の形の絶対パスでも書けるようにするため
- `<root>/.agents/skills`（どの会話からも書ける）

判定はサンドボックス（`server/src/sandbox/write-scope.ts`）が担う。SDK が `resolveToCwd` で解決した絶対パスを `resolve()` で `..` まで畳み、**実在する候補は `realpath` で解決した実パスと許可 root の実パスを比較する**（root 内を指す symlink は通す）。未作成の候補は最も深い実在祖先の realpath で判定し、壊れた symlink は拒否する（未作成の許可 root は lexical の収まりも見る。BFF に二重実装しない）。**許可 root の実パスは判定のたびに解決し直し、結果をキャッシュしない**（未作成の root を最寄りの実在祖先で固定すると、後から symlink に置き換えられたときに root 外の実パスを内側と誤認する）。write は `mkdir` と `writeFile`、edit は `access` / `readFile` / `writeFile` のすべてが同じ判定を通り、write の `mkdir` を先に許すと拒否パスでも workdir 外に親ディレクトリができるため `mkdir` でも拒否する。

拒否は HTTP 200 の `error` イベントとして返し（404 / 400 は使わない）、文言に許可場所（実行 cwd の絶対パスと `<root>/.agents/skills`）と cwd 相対の再試行例（`cafe.html`）を含める。`cwd` 自体の検証（実在しない・ディレクトリ以外・root 外）は従来どおり実行前の 400 / 404 のままで、モデルのツールエラーにはならない（[sandbox-api.md](sandbox-api.md#post-v1toolstoolexecute)）。

- `read` / `grep` / `find` / `ls` は変えない。`read` は添付（既定スペースは `<appdir>/uploads/<id>`）・ファイルスキル・pi docs を読むため広いままにする。`bash` はこのファイルツールのポリシーでは絞らないが、**Landlock で書き込みを作業ディレクトリ・共通スキル・`/tmp`・ホームのキャッシュ・デバイスファイルに限る**（`bash` のリダイレクトも同じ制限を受ける。[sandbox.md](sandbox.md#パスと並行実行)）
- 対象外: 他会話のスクラッチ、workdir を除く `.u7agent` 配下（添付は BFF が `POST /v1/files/upload` で書く）、`<appdir>/builtin-skills/**`、workspace root 直下（下記の永続化なしの縮退を除く）
- 作業ディレクトリ内の symlink は実パスで判定する。root 内を指すリンクは通し、root 外を指すリンク（壊れたリンクを含む）は拒否する
- worktree はアプリが作らない。会話が `git worktree add` するときは、作業ディレクトリの中へ切る（外のパスへの `write` / `edit` は拒否される）
- 会話の永続化が無効（`PI_SESSION_STORE` 未設定）の既定スペースは作業ディレクトリが root（`""`）になるため、境界は workspace root だけになる。分岐は足さず、root 直下への `write` / `edit` は通る（root 外だけを拒否する縮退）

## 実行時の隔離ではない

作業ディレクトリは**実行時の完全な隔離ではない**。cwd はツールのパス解決の起点を変え、**`write` / `edit` とエージェントの `bash`（とその子プロセス）の書き込み範囲を同じ作業ディレクトリへ閉じ込める**（[前節](#write--edit-の書き込み範囲)）が、読み取り・ポート・プロセスは全セッションで共有される。`/tmp` と `/dev/shm` も共有される。読み取りを制限しないため、他会話のスクラッチの内容を `read` / `bash` から見ることはできる。プロセス・ユーザー分離が必要になった時点でコンテナ・データ領域分離として別に設計する。

Landlock の保証範囲と残りの限界（`chmod` / `chown` / `utime` / `setxattr` は制限できない、ABI 4 では device ioctl が対象外など）は [sandbox.md の残存リスク](sandbox.md#残存リスク)を正とする。dev は `PI_SESSION_STORE` 未設定だと既定スペースの cwd が root になり、この境界が workspace root まで広がる縮退になるため、書き込み制限を検証するときは store を設定する。

ツール実行はリクエストごとの `cwd`（root 相対）を受け取り、サンドボックスが root 配下の実在ディレクトリへ解決してから、その実パス（write / edit の許可 root も定義に焼き込むため、要求 cwd の lexical 形との組）ごとに生成・キャッシュしたツール定義で実行する。`..` や symlink で root の外へ出る指定は 400。この検証も cwd の起点を決めるだけで、サンドボックスが読める範囲を絞るものではない。

## 関連 API

- `GET /api/files?path=<root 相対>` — 一覧（[api-files.md](api-files.md#ファイル一覧)）
- `POST /api/sessions` — 会話と作業ディレクトリの作成（[api-sessions.md](api-sessions.md)）

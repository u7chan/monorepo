# エージェント / スキル API

規約と索引は [api.md](api.md) を参照する。エージェント定義は `server/src/agents.ts` のカタログで、実体はアプリデータの SQLite へ保存し、再起動後も残る（[persistence.md](persistence.md)）。スキルはファイル（`.agents/skills`）と組み込みだけを正とし、GUI で登録する DB カタログは無い。本文中の JSON の `id` は形を示す任意の例で、ビルトインは汎用アシスタント `agent-general`。初期状態のユーザー定義エージェントと定型プロンプトは空。

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/agents` | ビルトイン + エージェント（ユーザー定義）の一覧（同梱の組み込みスキルを `builtinSkills`、アプリが扱うツールを `tools`、アップロード済みアイコンのストックを `uploadedIcons` で含む） |
| POST | `/api/agents` | エージェント作成 `{ name, description, systemPrompt, commonSkillNames?, builtinSkillNames?, toolNames?, icon?, model?, thinkingLevel?, networkApproval?, promptIds? }` |
| POST | `/api/agents/icons` | アップロード済みアイコンをアプリ共通ストックへ登録 `{ dataUrl }`（新規 201 / 同一画像は重複登録せず既存を 200 で返す。形式不正・16 KiB 超・上限超過は 400） |
| DELETE | `/api/agents/icons/:id` | アップロード済みアイコンをストックから削除（未知は 404。使用中のエージェント定義は書き換えない） |
| PATCH / PUT | `/api/agents/:id` | エージェント更新（キー省略は保持、`icon` / `model` / `thinkingLevel` / `commonSkillNames` / `builtinSkillNames` / `toolNames` / `networkApproval` の `null` と `promptIds: []` は指定解除。ビルトインは 400） |
| GET | `/api/prompts` | 定型プロンプトのマスタ一覧 `{ prompts }`（使用先 `usedBy` つき、保存した順） |
| POST | `/api/prompts` | 自作マスタの作成 `{ label, prompt }`（種別と ID はサーバーが決める） |
| PATCH | `/api/prompts/order` | 表示順の保存 `{ ids }`（応答は並べ替え後の `{ prompts }`） |
| GET | `/api/prompts/:id` | マスタ 1 件 `{ prompt }` |
| PATCH / PUT | `/api/prompts/:id` | 自作マスタの更新（キー省略は保持） |
| DELETE | `/api/prompts/:id` | 自作マスタの削除（使用中は 409 + `usedBy`、未知は 404） |
| PATCH | `/api/agents/order` | 表示順の保存 `{ ids }`（応答は並べ替え後の `{ agents }`。ビルトインは対象外） |
| DELETE | `/api/agents/:id` | エージェント削除（ビルトインは 400。ユーザー定義は 0 件まで減らせる） |
| GET | `/api/skills/files` | ファイルスキル（`.agents/skills`）と組み込みスキルの一覧 |

## エージェントの表示順

一覧の並びは端末ごとの表示設定（`localStorage`）ではなく、定義のプロパティとしてアプリデータへ保存する。正をサーバーの配列順にすれば、設定一覧・チャットのピッカー・選択の復元が自動で揃い、クライアントに並べ替えの合成ロジックを持ち込まない（[persistence.md](persistence.md#アプリデータsqlite)）。

- GET の `agents` は保存された並び順で返り、UI はそれを表示順に使う。`sortOrder` は app-db の内部に閉じ、`AgentDef` と応答形は変えない。
- ビルトインは先頭固定とし、並べ替えの対象にしない（`ids` に渡しても捨てる）。DB の行を持たず `POST /api/sessions` の既定も兼ねるため、「先頭 = 既定」を保つ。
- `ids` の正規化は「存在しない参照は捨てる」と同じ方針: 採用するのは既存のユーザー定義の id だけで、未知の id・重複・ビルトインは捨て、渡されなかった行は元の相対順で末尾に回す。`[]` と全件未知は現行順のまま。応答は正規化後の一覧で、これが以後の GET と一致する。
- 追加した定義は末尾に付く。更新（PATCH / PUT）では位置を動かさない（名前やアイコンの保存で並びが変わらない）。
- 保存は全件を 1 トランザクションで書き直し、途中で失敗したら 1 つも書かない。件数の上限は body スキーマが持つ。

```json
{ "ids": ["agent-example", "agent-example-2"] }
```

## ビルトインの汎用エージェント

セッション作成の既定エージェントを保証するため、汎用アシスタント `agent-general` はサーバー所有のビルトインとしてユーザー定義の `agents` に入れない。

- GET の応答は `builtinAgent` を別フィールドで常に返し、`agents` はユーザー定義だけになる（0 件も許す）。
- `PATCH` / `DELETE /api/agents/agent-general` は 400（`Built-in agent cannot be updated` / `Built-in agent cannot be deleted`）。
- ビルトインは編集できない前提なので、model / Effort も固定（どちらも未指定 = アプリ既定）。変更はチャット単位の Model / Effort ピッカーで行う（[model-effort.md](model-effort.md)）。
- `POST /api/sessions` の `agentId` 省略時はこのビルトインを使うので、ユーザー定義が 0 件でもセッションを作れる。
- GET の応答は同梱の組み込みスキルを `builtinSkills`（各件 `{ name, description, version }`）でも返す。これは全エージェントへ注がれる **ambient** なスキルで、既定は全部 ON。外すのはエージェント定義の `builtinSkillNames`（[エージェント定義のスキル許可リスト](#エージェント定義のスキル許可リスト)）。エージェント編集のスキル欄はこれをチェック可能な行として出し、外した分はそのエージェントの会話へ読み込まれない。ビルトインの閲覧ビューは許可リストを持たない（= 常に全部 ON）ので、チェックを出さず共通 / 組み込みを読み取り専用で並べる。`/api/skills/files` はサンドボックス未設定で 503 になるため使わず、BFF 起動時に読み込み済みの registry をそのまま載せる。
- GET の応答はアプリが扱うツールも `tools`（各件 `{ name, description, group, available, reason? }`）で返す。`group` はサンドボックスで動く `sandbox` と BFF ローカルの `app` で、画面のグループ分けに使う。`available` と `reason` は**取得時点のアプリ側の実効**（`PI_AGENT_TOOLS` / コンテンツ生成のキー / Web 検索の実行時トグル / `serve` の実体 / `ask_user` / `update_plan` / `publish_static_content` / `investigate`）で、エージェントの許可リストは掛けない（[ツール許可リスト](#ツール許可リスト)）。理由の文言はクライアント側の対応表が持ち、応答にはコードだけを載せる。
- 初期状態の `agents` は空。利用者が作成した定義だけが保存され、再起動後も残る。

```json
{
  "builtinAgent": {
    "id": "agent-general",
    "name": "汎用アシスタント",
    "description": "役割や口調を設定していない既定のエージェント",
    "systemPrompt": "",
    "icon": "preset:robot"
  },
  "builtinSkills": [{ "name": "skill-creator", "description": "スキルの作成を依頼されたときに使う", "version": "3" }],
  "tools": [
    { "name": "read", "description": "ファイルの内容を読む（スキル本文の読み込みも含む）", "group": "sandbox", "available": true },
    { "name": "web_search", "description": "Web を検索して上位ページの抜粋を取る", "group": "app", "available": false, "reason": "app_disabled" }
  ],
  "prompts": [],
  "agents": [],
  "uploadedIcons": []
}
```

## DB カタログの撤去

GUI で登録するスキル定義と `agents.skillIds` の割り当て（DB カタログ）は撤去済み。スキルの現行定義はファイルスキルと組み込みスキルだけで、同名の現行ファイルがあれば普通のファイルスキルとして使える。

- 旧 `/api/skills` と `/api/skills/:id` の CRUD は無い（新しい API へも転送せず、通常の未対応 API として 404 になる）。`GET /api/agents` はスキル定義の一覧を返さない。
- エージェントの作成 / 更新要求に `skillIds` が来た場合は、無視して成功にせず 400（`skillIds is no longer supported`）で拒否し、共通ファイルへ副作用を持たない。
- スキルのデータはファイルへ書き出さず、旧 ID → name の対応表・割り当て変換・旧カタログの実行互換・専用の移行ロールバックは作らない。旧カタログの本文は履歴の表示にだけ残り、現在の `read` / `/skill:` / 索引には使わない（[api-sessions.md](api-sessions.md#スキル読み込みskillloads--skill)）。
- 古い会話（旧 `agent.skillIds` / `agent.skills` / `promptSnapshot.skills` 入りの meta）は開いて履歴を閲覧でき、開き直して再保存しても旧キーは復活しない（[session-files.md](session-files.md#metajson)）。
- **新しい DB を古いビルドで開く巻き戻しは非対応**（他データも消え得る。[persistence.md](persistence.md#アプリデータsqlite)）。


## ファイルスキル（`.agents/skills`）

共通（`<PI_APP_CWD>/.agents/skills`）のスキルと、アプリに同梱した**組み込みスキル**はセッションへ注入される。会話の作業フォルダ内の `.agents/skills` は探索しない。共通分は `commonSkillNames`、組み込み分は `builtinSkillNames` でエージェント別に絞れる（[エージェント定義のスキル許可リスト](#エージェント定義のスキル許可リスト)）。**共通分だけ** GUI から作成・編集・削除できる（変えられるのは説明と本文だけで、名前は作成時に決まり変更できない。組み込みは読み取り専用のまま）。組み込みを上書きしているときの見え方と、どのエージェントで有効かはエージェント編集のスキル欄と、ビルトインの閲覧ビューで見る。優先順位は `共通 > 組み込み` で、同名は一意化する。許可リストはこの一意化の**前**に当てるため、外した共通スキルと同名の組み込みは浮上して有効になる（ファイルの改名・削除・マージはしない）。発見と合成は `server/src/file-skills.ts`、同梱物は `server/src/builtin-skills.ts` が持つ。GitHub から取り込んだ共通スキルは置き場と扱いが違う（[GitHub 同期のスキル](#github-同期のスキル)）。

チャット側では `GET /api/sessions/:id/skills` がこの 2 種類（共通 / 組み込み）を優先順位つきで返し、入力補助の一覧と `/skill:` の展開（送信時に本文を取得）が同じ解決を共有する。セッション未確定の `GET /api/skills/session` は同じ解決をセッション作成前に走らせ、新規チャットのピッカーへ同じ形で返す（[api-session-turns.md](api-session-turns.md#get-apisessionsidskills)、[api-session-turns.md](api-session-turns.md#get-apiskillssession)、[persistence.md](persistence.md#スキルの扱い)）。

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/skills/files` | 共通スキルと組み込みスキルの一覧。サンドボックス未設定は 503、サンドボックス側の失敗は 502 |
| GET | `/api/skills/files/export` | 共通スキル（`.agents/skills`）の ZIP エクスポート（保存名は `skills.zip`）。`relativePath`（直下のスキルの `SKILL.md`）を付けるとそのスキル 1 つだけ（保存名は `<フォルダ名>.zip`）。`.agents/skills` かスキルが無ければ 404、直下のスキルでない指定は 400、上限超過は 413 |
| GET | `/api/skills/files/export/check` | エクスポートの見積り（`kind` / `name` / `bytes` / `entries` / `skipped`）。download の `check` と同じ形で、UI は 413 の理由を先に出す。`relativePath` の扱いは export と同じ |
| POST | `/api/skills/files/import` | 共通スキルの ZIP 取り込み（raw body。`?dryRun=true` / `?replace=<名前>` の繰り返し）。構造不正は 400 / 413 で何も書かず、plan / apply で応答の形が違う |
| GET | `/api/skills/files/detail` | 共通スキル 1 件の編集内容（`?relativePath=`）。name / description / 未 trim の body / relativePath / fileVersion / 編集可否と理由 |
| POST | `/api/skills/files` | 共通スキルの新規作成（`{ name, description, body }`）。既存ディレクトリ・同名の共通スキルは 409 |
| PATCH | `/api/skills/files` | 共通スキルの保存（`{ relativePath, fileVersion, description, body }`）。name は受け付けず、版の不一致は 409 |
| GET | `/api/skills/files/delete-preview` | 削除する専用フォルダ・付随ファイル・`treeVersion`（`?relativePath=`）。何も変更しない |
| DELETE | `/api/skills/files` | 専用フォルダを配下ごと削除（`?relativePath=&treeVersion=`）。成功は 204、版の不一致は 409 |

```json
{
  "skills": [
    {
      "name": "example",
      "description": "例のスキル",
      "path": "/workspace/.agents/skills/example/SKILL.md",
      "relativePath": ".agents/skills/example/SKILL.md",
      "scope": "user",
      "disableModelInvocation": false,
      "shadowed": [
        {
          "path": "/workspace/.agents/skills/example-2/SKILL.md",
          "relativePath": ".agents/skills/example-2/SKILL.md"
        }
      ],
      "overridden": false
    },
    {
      "name": "skill-creator",
      "description": "スキルの作成を依頼されたときに使う",
      "path": "/workspace/.u7agent/builtin-skills/skill-creator/SKILL.md",
      "relativePath": ".u7agent/builtin-skills/skill-creator/SKILL.md",
      "scope": "builtin",
      "disableModelInvocation": false,
      "shadowed": [],
      "overridden": false,
      "version": "3",
      "body": "---\nname: skill-creator\n---\n..."
    }
  ]
}
```

- 同名のスキルは優先順位（共通 > 組み込み、同じスコープ内は発見順）で一意化し、影になったファイルを `shadowed` に入れる。一覧では影になった分を警告として表示する
- 組み込みが同名のユーザースキルに負けた場合は、組み込み側の行を残して `overridden: true` を立てる（一覧では「上書きされています」）。`shadowed` はファイル同士の重複だけに使い、同じ関係を二重に出さない
- 設定 → スキルの一覧は、共通スキルと組み込みスキルを**ファイルスキル**として並べる。「すべて / 組み込み / 共通 / GitHub」のスコープタブと検索を付け、「すべて」では組み込み → 手元の共通 → リポジトリごとの GitHub 同期の順にまとめる。**「共通」は同期元を持たないスキルだけ**を指し、GitHub 同期のスキルは GitHub タブと件数に分ける（タブの合計が「すべて」と一致する）。行は名前・版・「自動起動なし」・説明（1 行 + `title`）・使用中エージェント数にし、相対パスは詳細へ譲る。GitHub 同期のスキルはリポジトリごとの sticky 見出しにまとめ、見出しのリポジトリ名を GitHub へのリンク（別タブ）にする。見出しには件数と最終同期を出し、右端の ⋯ から Sync / UnSync を行う。行には同期元を出さない。**「新しいスキル」の追加行は一覧の固定フッター**に、**一括エクスポート / インポート / 再読み込みは一覧の頭の帯**（`TabToolbar`）に置き（設定 → モデルと同じ位置）、追加行は**一覧を取得できたときだけ出す**（取得中 / 失敗の理由は一覧側の注記が示す。取得できないまま書き始めても保存で失敗するだけになる）。右ペインの案内も同じで、取得できていない間は「新しいスキル」からの作成を案内しない。行の選択は**一覧の root 相対 `relativePath`** で持ち、変更要求のキーと揃える（名前が同じでも別の行として扱う。上書きされた組み込みは同名の共通行と並ぶ）。読み上げ名は名前行（名前 / スコープ / 版）に閉じ、説明・警告・使用中エージェント数は button の外のテキストにする（行全体のクリックは `after` の overlay で保つ）。**使用中エージェント数**は catalog から client 側で数え、エージェントごとに許可リストを適用した後の実効集合を使う（`undefined` / `null` は全可視、`[]` はなし、同名は共通を優先。ビルトインの汎用アシスタントと既存セッションは対象外）。一覧の `overridden` だけで一律 0 にせず、カタログ未取得のときは 0 と断定せず件数を出さない。正は `client/src/lib/skillUsage.ts`（[ui-layout.md](ui-layout.md#設定の編集フォームエージェント--スキル)）
- 本文ビュー（`FileSkillPanel`）は **本文 / ファイル / 使用中** の 3 タブ + メタの 1 行（置き場 / 更新 / 使用中）で組む。説明はヘッダに置かず**本文タブの先頭に全文**を出し、編集 / 削除は詳細ヘッダの操作にする。最終更新は詳細の `mtime`（SKILL.md の更新時刻）を表示用に整形した目安で、編集内容を取得していない行（組み込みと、まだ詳細を開いていない行）には出さない。保存の競合検出に使う `fileVersion`（SKILL.md のバイト列の SHA-256）は画面に出さない。本文のコピーボタンは表示と同じ生テキストをコピーし、常時表示にする（hover で隠さない）。共通行は編集内容の `body`（frontmatter を除いた本文。閉じ行の改行は境界として含めず、改行は LF）、組み込みとプレビュー経由の行は frontmatter 込みの全文で、`FilePreview` の「本文をコピー」は表示用に正規化した本文（CRLF / CR → LF、末尾の空行を落とす）なので、行の種別ごとに別の契約になる（[file-preview.md](file-preview.md#コピー)）
- ファイルスキルは「本文 / ファイル / 使用中」のタブを持つ。使用中は読み取り専用のエージェント一覧で、ここから割り当ては変えない。ファイルタブは `FileBrowser` を root = SKILL.md の親ディレクトリで置き、`references/` / `scripts/` / `assets/` のファイルをタブ / 行番号 / ハイライト / HTML・Markdown・画像プレビューで開ける（[file-tree.md](file-tree.md#画面と-root)）。ファイルタブではメタ行（置き場）が `display` で隠れるため、ツリーの root を `FileBrowser` の上に caption として出す（パンくずは画面 root 相対なので、root は面ごとのヘッダ側に置く）。ダウンロード / 削除 / リネームの導線は出さない（`FileBrowser` の `readOnly`）が、行の ⋯ にはパスのコピー（相対 / 絶対）だけを残す。出す条件は `scope !== "builtin"` かつ workspace root 相対の `.../SKILL.md` の親が取れることで、判定は `client/src/lib/fileSkills.ts` の `fileSkillDir` が行う（絶対パス（POSIX / ドライブ / UNC）・空・`..` を含むパスは拒否）。組み込みは実体の無い仮想パスなのでタブを出さない
- ファイルタブは初回に開いたときだけ mount し、以降は `display` で隠して保持する（タブと選んだファイルを行き来しても取り直さない）。`filesOpened` は詳細を開いている間だけ持ち、一覧へ戻ると詳細ごと unmount して次の選択で取り直す
- チャットの本文からは、共通スキル配下の絶対パス（`<root>/.agents/skills/<name>/<file>`）をクリックすると**同じ見え方の読み取り専用の面**がチャットの右パネル / sheet に開く（`SkillFilesContent`。[file-tree.md](file-tree.md#面のモード作業フォルダとスキル)）。見た目（root の表示 / ツリー / タブ / 行番号 / ハイライト / HTML・Markdown・画像プレビュー）と `readOnly`（ダウンロード / 削除 / リネームを出さず、パスのコピーだけを残す）はこのファイルタブと同じで、違うのは**一覧（`GET /api/skills/files`）を引かずに root と path だけで開く**点と、作業フォルダ面とモードで往復する点。スキルを作った直後や、一覧に載らない配置（`SKILL.md` 以外）でも開ける。`fileSkillDir` の条件（末尾 `SKILL.md` など）は一覧の `relativePath` から親 root を導くときだけのもので、参照のパスには適用しない（参照の探索は `.agents/skills/` の下を見るだけで、`<name>` の下なら何でも skill dir にする）
- ファイルスキルの本文は一覧の応答に含めない。モデルは `path` を `read` で読み、本文は `read` 時点のファイル内容になる（作成後に編集すればその内容、削除すれば読取り失敗）。設定の本文ビューも同じで、共通行は選択のたびに（同じ行を押し直したときも）`GET /api/skills/files/detail` で `relativePath` を読み直す（この応答の本文が編集フォームの初期値になり、閲覧と保存が同じ取得結果を見る）。共通行以外は `GET /api/files/preview` を使い、2 MiB 超・バイナリ・削除済みはサンドボックスの文言をそのまま出す。組み込みはワークスペースに実体が無いため、`body` / `version` を一覧へ載せ、本文ビューはこの `body` をそのまま出す（`body` は SKILL.md の frontmatter 込みの全文）
- 共通行の編集は名前を表示のみ（新規だけ入力）、説明と本文だけを編集できる。本文は frontmatter の閉じ行の直後から始まるため、本文欄と API の `body` は**閉じ行の改行を除いた**本文で、保存では必ず付け直す（先頭空行を消しても閉じ行と本文を癒着させない。本文中の改行と前後の空白はそのまま扱う）。自動起動の切替（`disable-model-invocation`）と YAML 全文の編集は出さない。新規はフォームの名前から `<root>/.agents/skills/<name>/SKILL.md` を作る（サーバーが組み立て、既存ディレクトリ・同名の共通スキルは 409。上書きも連番化もしない）。編集内容が保存できないファイル（frontmatter が特殊、内容が読込不能）は閲覧だけを許し、理由を本文ビューの注記に出す
- 保存が 409 で止まったときは入力した内容をフォームに残し、`再読み込み` を促す（強制上書き・自動再送は作らない）。削除は専用フォルダと付随ファイルの一覧・`treeVersion` を `delete-preview` で取り直してから確認を出し、取り消したら何も変更しない。成功後は一覧を取り直し、選択を解除する。保存 / 削除の後に対象が切り替わっても、古い本文や成功の通知を別の対象へ混ぜない（取得は対象ごとの世代で無効化する）
- 保存の要求は既存の BFF の上限（64 KiB）のままにする。超過は 413 で拒否し、本文を切り詰めない。この上限を超えるスキルは閲覧だけを許し、編集内容の応答（`editable: false`）とフォームの注記で理由を示す（切り詰めて保存はしない）
- エクスポート / インポート（`export` / `export/check` / `import`）はサンドボックス側で完結させ、BFF は本文と応答を検証して中継するだけにする（`relativePath` も解釈せず中継し、省略と空文字を取り違えない）。`import` は一覧を 2 回引かず、plan はスキルを何も変更せず（受信 ZIP の置き場として `.agents` を作ることはある）、apply は適用した結果を返す（一覧を取り直すのは画面側で、帯の再読み込み 1 つを使う）。詳細な契約と検証は [sandbox-api-skills.md](sandbox-api-skills.md#スキルのエクスポート--インポート) を参照する
- 画面の導線は同じ `.agents/skills` 全体への操作なので、一覧の**頭の帯**（`TabToolbar`。設定 → モデルと同じ形）に**一括エクスポート**と**インポート**を置く（スクロールする行の外なので、件数が増えても位置が下がらない）。狭い幅で 3 つが入らないときは帯の操作を折り返す（帯は `overflow-hidden` なので、はみ出させると押せない操作ができる）。**ラベルは「持ち出し / 取り込み」ではなく「一括エクスポート / インポート」にする** — 詳細ヘッダは 1 スキルなので「エクスポート」のまま。何が出入りするか (ZIP) をラベルだけで読めるようにし、ダウンロードと同じカタカナ技術語に揃える。**詳細ヘッダにも、開いている共通スキル 1 つだけを同じ ZIP 形式で持ち出す「エクスポート」を置く**（編集の隣。狭い幅ではアイコンだけにし、読み上げ名にスキル名を入れて帯の一括エクスポートと範囲を区別する）。出すのは閲覧のあいだの共通スキル（`.agents/skills` 直下）だけで、組み込み・入れ子のスキルと編集中は出さない（編集中の下書きは ZIP に入らない。入れ子は全体にも入らず、インポートも直下しか受けない）。ZIP は全体と同じ `<フォルダ名>/…` の前置で、インポートが受け付けるスキルならそのまま戻せる（フォルダ名と `name` の不一致のように plan が invalid にするスキルも、全体と同じくそのまま出す）。進行中は一括エクスポートと共有し、どちらも二重に送らない。エクスポートは除外の指定が無いため確認ダイアログを出さず、`export/check` の見積りだけを見て `<a download>` のプログラム的クリックで始める（`.agents/skills` が無い 404、上限超過 413、0 件は理由を注記へ出す）。一覧のボタンには `一括エクスポート（<一覧の件数>）` と件数を添え、件数は一覧にある exportable な共通スキル（直下）を数える（ZIP のエントリ数ではない。一覧が未取得なら件数を出さず、0 件なら `（0）` を出す。隠しフォルダなど一覧に載らない項目は ZIP に入り得るし、外部変更で一覧が古いときもずれ得る）。開始の注記には `export/check` の合計サイズを出す。インポートは選んだ `File` を保持したまま plan（`dryRun=true`）を 1 回取り、`new` / `identical` / `conflict` / `invalid` を状態と理由つきで並べる専用ダイアログを出す。**置き換えを選べるのは `conflict` だけ**で、既定では 1 つも選ばず、全選択も `conflict` だけを対象にする（`new` は常に取り込み、`identical` は常に書き込まず、`invalid` は常にスキップする）。適用は plan と**同じ `File`** を `replace` つきで送り、`applied` / `skipped` を出してから一覧を取り直し、取り込んだスキルを選択する（選択はダイアログを閉じてから行う）。plan / apply の失敗は理由をそのまま注記へ出し、部分適用の結果は出さず一覧だけ取り直す（巻き戻すのはサーバー）。送信中の二重送信は画面側で止め、適用中はダイアログを閉じさせない（結果と一覧の取り直しを取りこぼさない）。ファイル選択の取消では何もしない。判定と状態遷移は `client/src/lib/skillArchive.ts`、文言は `client/src/lib/fileSkills.ts` が正
- `.agents/skills` がまだ無い workspace ではエラーにせず、組み込みだけを返す（サンドボックスの 404 を空の一覧として扱う）。サンドボックス未設定は 503、接続失敗・走査の期限切れ（[sandbox-api-skills.md](sandbox-api-skills.md#get-v1skills)）は 502
- 発見一覧はセッション作成・復元のたびに取り直す
- `disable-model-invocation` のスキルは system prompt の `available_skills` から外れる（本文は `path` を `read` すれば読める）。一覧が fat になる場合はこれで逃がす。エージェント定義の `allowNaturalInvocationBuiltin` / `allowNaturalInvocationFile` も、対象のスコープのスキルを同じく索引から外す（[自然文での発火](#自然文での発火)）

### 組み込みスキル

- `server/src/builtin-skills/<name>/SKILL.md` をアプリに同梱し、起動時に SDK の `loadSkillsFromDir` で読み込む（frontmatter の検証も SDK に委譲し、同梱物が壊れていれば起動しない）。版は `server/src/builtin-skills.ts` の `VERSIONS` で宣言し、一覧に表示する。SKILL.md を読まなくても置き場所を外さないよう、system prompt にも置き場（`<root>/.agents/skills`）を明記してある（`server/src/session-prompt.ts` の `appendSystemPrompt`）
- ワークスペースへ実体を作らない（git status を汚さず、アプリ更新で常に最新、改変不可）。`path` は仮想パス `<root>/.u7agent/builtin-skills/<name>/SKILL.md` になる。SDK の `sourceInfo.scope` に組み込みが無いため `temporary`（path 扱い）にする
- モデルの `read` は BFF が横取りして同梱の本文を返す（サンドボックスへ送らない）。`ls` / `grep` / `find` / `bash` からは見えない。`PI_AGENT_TOOLS` から `read` を外した構成ではモデルは本文を読めず、一覧表示だけになる（エージェント定義の `toolNames` でも同じく外せる。[ツール許可リスト](#ツール許可リスト)）
- 仮想パスは実ファイルが無く、`write` / `edit` の書き込み範囲（セッションの作業ディレクトリと `<root>/.agents/skills`）の外なので変更できない（同梱物を変えるにはイメージを更新する）。`read` は常に同梱の本文を返す
- カタログ（`GET /api/agents`）の対象外。ビルトインの汎用アシスタントは `allowNaturalInvocationBuiltin` / `allowNaturalInvocationFile` がどちらも `false` 固定で、自然文では発火しない（[自然文での発火](#自然文での発火)）。エージェント別の ON / OFF は `builtinSkillNames`（[エージェント定義のスキル許可リスト](#エージェント定義のスキル許可リスト)）で行い、外した組み込みは一覧（`GET /api/sessions/:id/skills`）・`skillsOverride` の索引・`read` の横取り・system prompt の案内（`appendSystemPrompt` の `serve` / `skill-creator` への言及）・`serve` ツールの説明（`createServeToolDefinitions` の skill 参照）のすべてから消える。同名のファイルスキルがあるときはファイル側が浮上し、`overridden` の行も出なくなる
- 同梱物を追加するときは `server/src/builtin-skills/<name>/SKILL.md` を足し、`VERSIONS` に版を追加する（Docker は `server/src/` ごとイメージへ入るので Dockerfile の変更は不要）
- 同梱しているスキルの名前と版は `server/src/builtin-skills.ts` の `VERSIONS`、本文と使い方は各 `SKILL.md` が正（設定 → スキルにも出る）。`serve` は `serve` ツールと同じ経路を使い、起動に成功したコマンドがその作業ディレクトリの実績として記録される（[sandbox.md](sandbox.md#serveサービスの公開と起動停止)）。**自己検証は `debug_start` で 127.0.0.1 の 18000 帯を使い、ユーザーへ見せるときだけ `start` で 8080 に出す**（デバッグ起動は実績へ記録されない）。`browser` はヘッドレスブラウザでの確認と撮影を担い、デバッグ用 serve のポートを `127.0.0.1` で開く（[browser.md](browser.md)）。起動の作法を `appendSystemPrompt` に書かないのは、契約の正をスキル側の 1 箇所に保つため。環境変数の種別ごとの注入先も同じ理由で、要約だけを `serve` ツールの guideline に短く置き、契約の正はスキルに保つ

## GitHub 同期のスキル

公開 GitHub リポジトリを**同期元**として登録し、手動の操作だけで一方向に取り込む。取り込んだスキルは共通スコープに並ぶが、置き場は `<PI_APP_CWD>/.u7agent/skill-sources` で、`.agents/skills` の手動スキルとは混ぜない。BFF が GitHub から固定コミットの ZIP を取得し（`server/src/github-repository.ts`）、サンドボックスが展開・検証・反映する（[sandbox-api-skills.md](sandbox-api-skills.md#github-同期v1skill-sources)）。

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/skills/sources` | 登録済みの同期元（コミット・最終同期日時・版・スキル名） |
| POST | `/api/skills/sources/preview` | 取り込みは `{ url }`、同期は `{ repoId }`。何も登録せず、追加 / 更新 / 削除の差分と 1 回限りの確認 token を返す |
| POST | `/api/skills/sources/apply` | `{ token }` の内容だけを反映する。確認が失効していれば 409 |
| DELETE | `/api/skills/sources` | `?repoId=&revision=` の同期元を、そのスキルごと解除する。版の不一致は 409 |

- 同期元の同一性は GitHub の repository ID で決める。登録済みの ID の URL を取り込むと同期の確認になり、同じ URL でも ID が変わった（作り直された）リポジトリは同期しない。移動・改名のリダイレクトは追わず、現在の URL の指定を求める
- 反映は確認した内容だけを使い、取得し直さない。確認の後に反映や解除があると、状態が元に戻っていても失効する
- 取り込みの単位は、ルートに `SKILL.md` があれば 1 スキル、無ければ直下の非隠しフォルダ 1 つずつ。対象の選び方の正は `server/src/sandbox/skill-source-selection.ts`。隠し項目とエージェント向けの指示ファイルは展開しない
- 対象に symlink・特殊ファイル・スキルとして読めない `SKILL.md`・`name` の無い `SKILL.md` が 1 つでもあれば、**リポジトリ全体を反映しない**（一部だけ取り込むと、上流の版と手元の版の対応が崩れる）
- 名前は手動の共通スキル・他の同期元・同じリポジトリ内と重ねない。後から同名を作成・ZIP インポート・復元する操作も拒否し、置き換えるには先に解除する（優先順位で黙って隠さない）
- スキルは `/skill:` とスキルボタンの**明示起動だけ**で使い、起動モードの設定でも自然文の発火に戻せない。SDK のスキル一覧にも渡さない（SDK は自分の持つ一覧で `/skill:` を展開するため、同期や解除の後も開いた会話が古いパスを読む）。BFF が送信時の状態で展開するので、開いたままの会話にも次の一覧と起動から反映する
- エージェントの許可リストは `commonSkillNames` に `github:<repository ID>/<name>` を持つ（`server/src/skill-source.ts`）。名前だけの指定は手動の共通スキルだけを指し、同期スキルと手動スキル、別の同期元の間で指定は引き継がない
- 管理領域はファイル変更 API と `write` / `edit` が拒否する。読み取りは通常どおり

採用しなかった案:

- `git clone`: BFF は子プロセスを起動しない。履歴と認証の扱いも要らない
- `.agents/skills` への直接展開: 手動の編集・ZIP・バックアップと区別できなくなる
- 版ごとのディレクトリを symlink で切り替える公開: スキルのパスの実体が同期のたびに変わり、symlink の脱出を拒否する既存の検査とも合わない

非ゴール: 非公開リポジトリと認証、ブランチ / タグ / サブディレクトリの指定、自動・定期の同期、上流への書き戻し、取り込んだスクリプトの実行。

既知の制限:

- この拒否は任意の bash と外部エディタには及ばない（bash は実行環境の書き込み範囲の制限に従うだけ）。改変された管理領域は次の同期（同じコミットでもよい）で元に戻り、`.agents/skills` に直接作った同名は手動側が優先される
- GitHub は未認証で呼ぶため、利用制限に達すると時間をおくまで確認できない
- 内容が正しくないスキルが上流に 1 つでもあるリポジトリは、直るまで取り込めない

## エージェント定義のアイコン

エージェント定義には任意の `icon` を持たせられる。値はアップロード画像の webp / png の data URL か、同梱プリセットの `preset:<id>` のどちらか。設定 → エージェント でプリセットを選ぶか画像をアップロードすると、クライアントが `icon` に保存する値を組み立てる。

アップロード画像は、クライアントが 256×256 へ contain で縮小し、webp（返せない環境は png）へ再エンコードしてから送る。元画像の形式・大きさは問わず、保存されるのは常にこの 1 経路の結果になる。

- 受理するのは `data:image/webp;base64,` と `data:image/png;base64,` だけ。svg はスクリプトを持ち込めるため受理しない（jpeg / gif も常に再エンコードされるため受理しない）。
- デコード後の生バイトは 16 KiB 以下。超過は 400（`Icon must be at most 16 KiB`）。単体の作成 / 更新は body 上限 64 KiB なので、16 KiB なら `systemPrompt` と同居できる。
- 形式違いと非正規の base64（`AAA` のような端数、再エンコードと一致しない値）は 400。先頭の署名（PNG / `RIFF....WEBP`）までは見るが、最後までデコードできるかは見ない（クライアントが常に再エンコードするため実運用では一致し、表示側は読み込み失敗で `SparkleIcon` に落ちる）。`text()` の trim + slice は通さない（base64 を切ると壊れた画像が保存される）。
- 未指定はキーを省略し、`null` は保存・応答に現れない。更新はキー省略で保持、`icon: null` で解除する（`model` / `thinkingLevel` と同じ規則）。

プリセットは `preset:<id>`（id は `[a-z0-9-]{1,32}`）で保存する。サーバーは id の形だけを検証し、実在はクライアントが解決する（未知の id と読み込み失敗は星へ落ちる）。

- 同梱プリセットは `client/src/assets/agent-icons/` に WebP（16 KiB 以下）で置き（ビルドでハッシュ付きの `/assets/` に出るため長期キャッシュが効く。`public/` 配下は `no-cache` になる）、設定 → エージェント のアイコングリッドから選ぶ。ビルトインの汎用アシスタントは専用の同梱プリセットを使い、自作エージェントの選択候補とは分ける。一覧と保存値・表示先の対応は `client/src/lib/agentPresets.ts` が正。
- アップロード画像は `POST /api/agents/icons` でアプリ共通のストック（`agent_icons`、最大 50 件、同一 `dataUrl` は重複排除）へ即時保存し、`GET /api/agents` の `uploadedIcons` で一覧を返す。設定画面で別のアイコンへ切り替えてもストックからワンクリックで戻せ、他エージェントにも使い回せる。ストックから `DELETE /api/agents/icons/:id` で削除しても、各エージェントは `icon` へ data URL のコピーを持つため使用中の表示は壊れない。
- 設定 → エージェント の UI には未設定へ戻す解除ボタンを置かず、新規作成時は同梱プリセットからランダムに 1 つを初期選択する。すでに未設定（星）で保存済みの既存エージェントは互換のため表示を星のまま保ち、設定画面で保存するときにプリセットまたはアップロード画像を選ばせる。
- バックアップの export / import は `preset:` と `uploadedIcons` をそのまま往復する。この形式を知らない版へ戻すと import は 400（形式追加時の既知の制限）。
- assistant の吹き出しは [応答時の表示名とエージェント ID](api-session-state.md#get-apisessionsidhistory) を使う。アイコンはその ID からカタログを引くため、同じエージェントのアイコンを編集すると過去の吹き出しにも反映される。応答者が不明な旧履歴は「アシスタント」と既定アイコンで表示する。
- 表示する場所は 設定一覧 / 設定エディタ / コンポーザー / エージェント選択のリスト / セッション行 / assistant の吹き出し / firstview。未設定・未知の preset・画像の読み込み失敗は星のマーク（`SparkleIcon`）へフォールバックする。

```json
{
  "id": "agent-example",
  "name": "コードレビュー",
  "icon": "preset:lantern-explorer"
}
```

```json
{
  "id": "agent-example",
  "name": "コードレビュー",
  "icon": "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoQABAABUB8JQBOgCHwAP7+4AAAAA=="
}
```

## エージェント定義の Model / Effort

エージェント定義には任意の `model`（`{ provider, id }`）と `thinkingLevel` を持たせられる。それぞれ独立して任意で、片方だけの指定や、Model 未指定で Effort だけの指定もできる。ビルトインの汎用アシスタントはどちらも未指定。

- GET は未指定項目のキーを省略し、`null` は保存・応答に現れない。
- 更新要求はキー省略で保持、`model: null` / `thinkingLevel: null` で指定解除する。
- 作成の body はキー省略を未指定として受け付け、追加項目の無い定義もそのまま使える。利用不能なモデル参照も形式が正しければ定義には保持できる（実行時に検証してエラーになる）。
- 不正な `ModelRef` や未知の `thinkingLevel` は 400。

```json
{
  "agents": [
    {
      "id": "agent-example",
      "name": "コードレビュー",
      "description": "バグや保守性の問題を重要度順にレビューする",
      "systemPrompt": "…",
      "model": { "provider": "<provider>", "id": "<id>" },
      "thinkingLevel": "high"
    }
  ]
}
```

## 定型プロンプトのマスタと参照

空の会話に出す定型文は、エージェントから独立したアプリ共通のマスタ（`prompts`）として持つ。エージェントはマスタを順序付きの `promptIds` で参照し、応答では解決済みの `prompts`（`{ id, kind, label, prompt }` の配列）として載る。空の会話の firstview に `label` のボタンとして並び、押すと入力欄のチップになり、送信時に本文と結合される（セッションタイトルの元は結合前の本文）。

- マスタの種別は `custom`。アプリ同梱の組み込みマスタは持たず、旧版の `builtin` 行は起動時に消す。
- `GET /api/agents` の `prompts` は選択肢（全マスタ）で、`agents[].prompts` は各エージェントが参照している解決済みの値。どちらも並びはサーバーが決め、表示の同一性は `id`（同じ本文の別マスタを本文でまとめない）。
- エージェントの作成・更新は `promptIds` を受け、**未指定は現状維持、`[]` は全解除**。未知・重複・上限超過は保存の前に 400 で断り、部分保存しない。
- 旧 `suggestions` の書き込みは 400（`suggestions is no longer supported; use promptIds`）。黙って捨てて保存成功と誤認させない。
- マスタは `label` / `prompt` を trim して保存し、上限はそれぞれ 60 / 500 文字（超過は切らずに 400）。**作成は両項目が必須**で、未指定・空文字は保存前に 400（更新は省略した項目を現在値のまま保つ）。一意制約は付けず、同文の別マスタを持てる。マスタ全体の件数に上限は掛けず、エージェント 1 体の参照上限だけを DB と API の両方で守る。
- 使用中の削除は 409 で、応答の `usedBy`（`{ agentId, agentName }`）に使用先を返す。データは変更しない。エージェントを削除してもマスタは残り、参照だけが外部キーの `ON DELETE CASCADE` で消える。
- 組み込みの汎用アシスタントは定型プロンプトを参照しない。

```json
{
  "id": "agent-example",
  "name": "コード実装",
  "promptIds": ["prompt-example-custom", "prompt-example-custom-2"]
}
```

## 定型プロンプトの表示順

一覧の並びは端末ごとの表示設定ではなく、マスタのプロパティとしてアプリデータへ保存する。正をサーバーの配列順にすれば、設定一覧とエージェントの定型タブの候補が同じ順で揃う（[persistence.md](persistence.md#アプリデータsqlite)）。

- GET の `prompts` は保存された並び順で返る。`sortOrder` は app-db の内部に閉じ、`PromptDef` と応答形は変えない。
- 組み込みマスタは持たないため、並べ替えの対象はすべて自作になる。
- `ids` の正規化はエージェントの表示順と同じ: 採用するのは既存の自作の id だけで、未知の id・重複は捨て、渡されなかった行は元の相対順で末尾に回す。`[]` と全件未知は現行順のまま。応答は正規化後の一覧で、これが以後の GET と一致する。
- 追加したマスタは末尾に付く。更新（PATCH / PUT）とエージェントの参照の保存では位置を動かさない。
- 保存は全件を 1 トランザクションで書き直し、途中で失敗したら 1 つも書かない。400 = 本文が不正、503 = DB 障害（[エージェントの表示順](#エージェントの表示順) と同じ方針）。

```json
{ "ids": ["prompt-example-b", "prompt-example-a"] }
```

## エージェント定義のスキル許可リスト

エージェント定義には任意の `commonSkillNames`（共通スキル）と `builtinSkillNames`（組み込みスキル）を持たせられる。どちらも対象スコープの `name` の配列で、対象は名前のとおり `<PI_APP_CWD>/.agents/skills` の共通分とアプリ同梱の組み込み分だけ。名前の正は一覧の `name`（`SKILL.md` の frontmatter `name`）で、ディレクトリ名ではない。GitHub 同期の共通スキルだけは同期元の ID を含む指定にする（[GitHub 同期のスキル](#github-同期のスキル)）。

- 未指定（キーなし）は既定（共通 = 全可視、組み込み = 全部 ON）、`[]` はすべて OFF。この 2 つは混同しない（保存の NULL と `"[]"` に対応する。[persistence.md](persistence.md#スキルの扱い)）
- 更新要求はキー省略で保持、`null` で解除（未指定へ戻す）。`[]` は「すべて OFF」への上書きで、解除ではない。
- GET は未指定のときキーを省略し、`[]` はそのまま返す。
- 上限は 200 件 / 1 件 200 文字。trim / 空文字の除去 / 重複排除は保存時に行い、非配列と上限超過は 400。1 件の長さはワークスペースの 1 セグメント名の上限（`server/src/sandbox/protocol.ts` の `SANDBOX_MAX_ENTRY_NAME_LENGTH`）と揃える。
- 実在しない名前も保存できる（BFF はワークスペースを見られないため、組み込みも同梱の registry 以外の存在検証はしない）。実行時は無視され、一覧にも出ない（スキル欄は「見つかりません」として出す）。`SKILL.md` の frontmatter `name` を改名すると保存済みリストは古いままになり、同梱物が入れ替わったときも保存した名前は残る（ディレクトリ名では追えない）。
- セッションは作成時のスナップショットで動き、定義の編集は既存セッションへ遡及しない（[api-session-turns.md](api-session-turns.md#get-apisessionsidskills)。文脈が空になるときの例外は [run-lifecycle.md](run-lifecycle.md#状態)）。

許可リストは一意化の前に当てるため、外した共通スキルと同名の組み込みが浮上して有効になる。明示リストにした後に増えた共通 / 組み込みスキルは自動では有効にならない（`builtinSkillNames: []` はアプリ更新で同梱物が増えても 0 件のままで、検証用のエージェントを作れる）。

```json
{
  "id": "agent-example",
  "name": "コードレビュー",
  "commonSkillNames": ["writer"],
  "builtinSkillNames": ["skill-creator"]
}
```

## 自然文での発火

エージェント定義には任意の `allowNaturalInvocationBuiltin` と `allowNaturalInvocationFile`（どちらも真偽値）を持たせられる。**起動モードはスコープ別の 2 設定**で、未指定 / `true` = 自然文でも発火する（既定）、`false` = 対象のスキルを `/skill:` とスキルボタンからのみ起動する。

- `allowNaturalInvocationBuiltin` の対象は組み込みスキル（`builtinSkillNames` で絞った後の実効）。`allowNaturalInvocationFile` の対象はファイルスキル（共通 `.agents/skills`）で、`commonSkillNames` で絞った後の実効。2 つは独立し、片方の `false` は他方へ波及しない。**API 名の「ファイル」は UI の「ユーザー作成（共通）」と同じ対象**を指す
- `false` のときは、対象スコープのスキルを SDK の `disableModelInvocation` として扱い、system prompt の `available_skills` から外す。索引から外れるだけで、本文と `/skill:` の展開・スキルピッカーは残る（[ファイルスキル](#ファイルスキルagentsskills) の `disable-model-invocation` と同じ）。ファイル側の `disable-model-invocation` とは OR で、設定で発火に戻すことはできない
- 一意化は許可リスト → 同名の一意化 → スコープ別の `false` の順で当てる。同名で共通が勝った場合、組み込み側は `overridden` になり、組み込みが発火側でも索引へ繰り上げない（外した名前の下位スキルが浮上する現行順序を変えない）
- `serve` / `skill-creator` を指す system prompt の案内と `serve` ツールの説明は**組み込み側だけ**を見る。組み込み ON / ファイル OFF で案内を落とさない
- ビルトインの汎用アシスタントはサーバー定義で両方 `false` 固定。閲覧ビューはスコープ別の 2 行をどちらも OFF・読み取り専用で出し、`builtinSkillNames` の有無に依らず自然文では発火しない（古いスナップショットに値が無くても id で倒す）
- セッションは作成時のスナップショット（`meta.agent.allowNaturalInvocationBuiltin` / `allowNaturalInvocationFile`）で動き、定義の編集は既存セッションへ遡及しない。`false` のときだけキーを載せ、**新規 snapshot に分割前の旧キー `allowNaturalInvocation` は書かない**
- 旧セッション meta の `allowNaturalInvocation` は読み取り専用のフォールバックで、スコープごとに「新キー > 旧キー > 既定 `true`」の順で解決する。旧 `false` は「全部手動」の意図なので両方 `false` として読む（旧 `false` + 新 `builtin: true` + file 省略なら、builtin は ON / file は OFF）
- **書き込み API の旧キーは 400**（`allowNaturalInvocation is no longer supported; reload the settings page`）。旧タブは分割後の状態を表示・送信できないため、旧 `false` だけを受理すると「旧 `true` で解除できない」「旧タブの保存で両方 OFF に落ちる」などの部分互換の誤解を生む。`z.object` は未知キーを黙って落とすので、旧キーは入力 shape に残して catalog で検出する
- 更新はキー省略 = 現在値の維持、`null` = 既定 `true` への解除。2 キーは独立で、片方の指定が他方の値を変えない
- エージェント編集のスキルタブは起動モードを **組み込み / ユーザー作成の 2 行**に分け、`自然文でも発火` のスイッチで編集する（OFF は `手動のみ` のチップ）。ファイル一覧の取得に失敗してもファイル側の行は残す（一覧の有無とエージェント設定は別）。ビルトインの閲覧ビューは同じ 2 行を操作できない状態で出す（[ui-layout.md](ui-layout.md#設定の編集フォームエージェント--スキル)）

```json
{
  "id": "agent-example",
  "name": "検証用エージェント",
  "allowNaturalInvocationBuiltin": false,
  "allowNaturalInvocationFile": true
}
```

## ツール許可リスト

エージェント定義には任意の `toolNames`（ツール名の配列）を持たせられる。対象は `GET /api/agents` の `tools` に載る全件で、サンドボックスで実行する作業ツール（`group: "sandbox"`）と、BFF ローカルのアプリのツール（`group: "app"`）に分かれる。どの名前があるかの正は応答の `tools` で、サンドボックスの提供リストと作業ツールの名前は揃えてある。

- 未指定（キーなし）と `null` はどちらも全部 ON、`[]` はすべて OFF。この 2 つは混同しない（保存の NULL と `"[]"` に対応する。[persistence.md](persistence.md#アプリデータsqlite)）
- 更新要求はキー省略で保持、`null` で解除（未指定へ戻す）。`[]` は「すべて OFF」への上書きで、解除ではない。
- GET は未指定のときキーを省略し、`[]` はそのまま返す。
- 上限は 200 件 / 1 件 200 文字で、trim / 空文字の除去 / 重複排除は保存時に行い、非配列と上限超過は 400。上限はスキル名とは別の定数（ツール名はワークスペースの名前に縛られないため、同じ根拠を使い回さない）。
- 実在しない名前も保存できる（一覧の入れ替えで保存値を書き換えない）。実行時は無視され、エージェント編集のツール欄は「見つかりません」として出す。
- `request_network_access` は許可リストの対象外で、一覧にも載せない。`bash` を使える会話へ常に付く（[sandbox.md](sandbox.md#セッション単位の-egress-ポリシー承認)）。保存済みの `toolNames` に名前が残っていても無視する
- **実効はアプリ側の可否との積**で、どちらかが OFF なら OFF。アプリ側には `PI_AGENT_TOOLS`（デプロイ側の上限）、コンテンツ生成のキーと有効 / 無効、Web 検索の実行時トグル、`serve` / `ask_user` / `update_plan` / `publish_static_content` / `github_pull_request` / `github_read` / `github_comment` / `github_review` / `github_issue` / `investigate` の実体の有無が入る。`available: false` の行はチェックが入っていても使えず、理由（`deploy_allowlist` / `app_disabled` / `no_key` / `no_auth`）を画面の行に出す。
- `generate_image` は**設定で選んだ生成元（`openrouter` / `codex`）の認証**で決まる。OpenRouter は APIキーの行が無い / 復号できないときが `no_key`、Codex はサインインが無いときが `no_auth` で、`content_settings` の行が無いことだけを理由に落とさない（Codex はキーを使わない。サインインの期限切れは公開し、更新は生成時に SDK へ委ねる）。設定のトグルが OFF なら provider によらず `app_disabled`。
- `generate_speech` / `generate_bgm` は OpenRouter のキーが要るため、**キーの行が無いときだけ `no_key`**、行があって設定で OFF なら `app_disabled` になる（キーの再登録を促さない）。Codex のサインインだけでは開かない。
- `generate_bgm` も画像・TTSと同じ共有キーのゲートを使うBFFローカルツール。`toolNames` の積を登録名・定義・カタログに揃え、調査子やremoteツールには公開しない（[bgm-generation.md](bgm-generation.md)）。
- セッションは作成時の値をスナップショットとして持ち、復元はそれを使う（[api-session-turns.md](api-session-turns.md#get-apisessionsidskills) と同じ規則）。定義を編集しても、コンテキストか履歴をクリアするまで既存の会話の振る舞いは変わらない。子セッション（`investigate`）へは親の許可リストを読み取り専用の集合との積で引き継ぐ（[subagent.md](subagent.md)）。

```json
{
  "id": "agent-example",
  "name": "読み取り専用レビュアー",
  "toolNames": ["read", "grep", "find"]
}
```

## 入力の正規化

- リクエストボディの形と型は `server/src/schema.ts` の body スキーマで検証する。必須判定と正規化（trim / 上限 / 未知キー）は `server/src/agents.ts` が正で、許容範囲は上記のとおり。
- エージェント名の必須チェックや `model` / `thinkingLevel` の正規化・日本語エラー文言は `agents.ts` 側が持つ。body スキーマを厳格化しないのは、空 body の PATCH を no-op として通し、必須判定をカタログの文言のまま残すため。

## 定義のバックアップ

設定 → バックアップ（`/settings/backup`）の API は [backup.md](backup.md) の形式だけを扱い、エージェント / 定型プロンプト / 共通スキルの定義を持ち出す。`server/src/routes/backup.ts` が入口で、差分と適用は `server/src/backup/` に閉じる。

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/backup/export/check` | 書き出す対象の件数・見積りサイズ・スキル export の可否・ファイル名を返す。dry-run import はしない軽い見積りで、復元可否は保証しない |
| GET | `/api/backup/export` | バックアップ ZIP をストリームで返す。保存名は UTC の日付 |
| POST | `/api/backup/restore?dryRun=true` | 何も変更せず、現在との差分・削除対象・警告・ブロッカーを返す |
| POST | `/api/backup/restore` | 同じ ZIP を再 plan して適用する。ブロッカーが残っていれば 409 で何も変更しない |
| POST | `/api/backup/reset` | ユーザー定義エージェント / 自作プロンプト / 共通スキルを全削除する |

- `targets` は query の繰り返しで絞る。export は省略時に全対象、restore は manifest の部分集合だけを許可する（省略時は manifest の全対象）。
- restore は raw の ZIP body を受けるため `bodyGuard` より前に登録する。`content-length` の事前 413 と読み取り中の上限監視を入れ、受信は private な一時ディレクトリへ spool して必ず消す。
- `export/check` / `export` / `restore` / `reset` はプロセス内の 1 本の排他で直列化し、進行中は 409 の `busy` を返す。
- スキルの検証は既存の取り込み（`planSkillsImport` と同じ `importSkills({ dryRun: true })`）を再利用し、`invalid` だけでなく 400 / 413 も skills 対象のブロッカーとして 200 の plan に載せる。外側 ZIP の 400 とは分ける。
- DB トランザクションのコミット前に失敗した 503 にだけ `state: "not_stored"` を付ける。コミット後にスキルだけ失敗した場合は 200 の `complete: false`（partial）で、`not_stored` は付けない。

**スキル画面の「エクスポート / インポート」との違い。** スキル画面（`/settings/skills`）のエクスポート / インポートは共通スキルだけを対象にした ZIP で、インポートは同名を選んで置き換えるマージ操作である（[api-session-state.md](api-session-state.md) ではなく [ファイルスキル](#ファイルスキルagentsskills)）。バックアップ画面の「書き出す / 復元する」はエージェントと定型プロンプトも含む 1 つの ZIP で、復元は対象ごとの全置換（バックアップに無い既存の定義は削除）である。同じ語にしない。

# モデル / Effort の解決と変更

モデルの選択は「アプリ既定 → セッション作成時の指定 → チャット単位の変更」の 3 段階があり、実効値は常に pi セッション（`session.model` / `session.thinkingLevel`）を正とする。

プロバイダーの認証は available の入力になり、モデル候補（設定 → モデル の選択リスト）はその後段で available との積を取る。設定 → モデルから登録したAPIキーは runtime overlay として環境変数や `auth.json` より優先され、登録・削除の直後に available を再計算する（[model-settings.md](model-settings.md)）。

## モデル state の再計算

available とカタログは起動時に一度だけ読むのではなく、`readModelState()`（snapshot 読取 → `deriveModelState()`）で作り直し、`PiBff` の getter 群（`availableModels` / `modelOptions` / `selectedModel` / `defaultModelError` / `availabilityError` / `modelWhitelistExcludesAll` / `modelCatalog`）が常に同じ 1 参照を返す。再計算は認証変更と利用可能なモデルの保存のミューテーションロックの内側だけで行い、`getAvailable()` の失敗は「可用 0 + `availabilityError`」として公開する（古い可用一覧を成功として残さない）。導出そのものが失敗してもロックを壊さず、可用 0 の安全な state にする。`availabilityError` は health に出るため必ずマスカーを通す。実効選択（選択リストと既定モデル）は `setModelSelection()` で差し替え、公開 state へ効かせるのは `refreshModelState()` の 1 回だけ（setter → refresh の順）。

## アプリ既定の決定

アプリ既定モデルは、設定 → モデル の「モデルを選ぶ」タブで保存した値（`model_settings.defaultModel`）を使う。**保存値が無ければ既定は未設定**で、`ModelRuntime.getAvailable()` の先頭は使わない（先頭が契約で使えないモデルだと原因の分からない初回失敗になるため）。**利用可能な候補があるのに保存値が無い間**は `health.defaultModelUnset` を立て（候補 0 件は既定の話ではなく可用性エラーで、フラグは立てない）、新規会話はモデルを指定するまで 503 になる。保存値が利用できない場合は別のモデルへ黙ってフォールバックせず `health.defaultModelError` として返す（`ready` は候補が 1 つ以上あれば true のまま）。選択リストに未認証のモデルを既定として保存することはでき、その場合は保存時と画面表示で警告する（このとき候補ゼロなら `ready: false` になる）。

選択リスト（設定 → モデル の「モデルを選ぶ」タブ）を保存すると、available を組み立てる 1 箇所でその積を取り、そこから導出する `availableModels` / `modelOptions` / `selectedModel` / `resolveModel()` を一貫して絞り込む。個別にフィルタを足すと `PATCH /api/sessions/:id/settings` の経路から漏れるため、絞り込みはこの 1 箇所だけに置く。選択リスト未設定は全件表示。選択リストと available の積が空なら（available の取得自体が例外になったときはそのエラーを優先）、`availabilityError` に `MODEL_WHITELIST_EMPTY_MESSAGE` を入れて `health.ready` を false にし、`errorCode: "model_whitelist_empty"`（互換のための名前。文言は 設定 → モデル へ誘導する）で原因が選択リストだと分かるようにする。認証が無い場合も選択リストが効いている以上候補は空になるため、このエラーは認証エラーより優先する。

`PI_MODELS` / `PI_MODEL` / `PI_PROVIDER` は読まない。設定されていても無視し、`GET /api/settings/models` の `ignoredEnvironmentVariables` と起動ログで移行（削除）を促す。

モデル能力（対応する Effort の段階）は `@earendil-works/pi-ai` の公開ヘルパー `getSupportedThinkingLevels` / `clampThinkingLevel` を使う。`@earendil-works/pi-ai` は SDK と同じ版を直接依存として持ち、推移依存の内部パスや dist 深部は import しない。`typebox` は `Type` / `Static` を `@earendil-works/pi-ai` が再エクスポートしないため直接依存として持つ。SDK とは独立に解決されるので版を揃える必要はなく、`Type.Object()` などが返すのはシンボルを持たない JSON Schema で、ツール引数も JSON Schema として検証されるため、ビルダーの版は実行時の検証に参与しない。揃える必要があるのは SDK の `ToolDefinition` が使う `TSchema` / `Static` との型だけ。SDK 1.5.0 からツール引数の検証は `@earendil-works/pi-schema` で動くので、JSON Schema の外にある TypeBox の機能（`Type.Refine()` / codec / `Format.Set()` など）はツール引数には効かない。`Type.BigInt()` / `Type.Undefined()` は SDK 1.5.1 から TypeBox と同じ変換（`"42"` / `42` は `42n`、`null` は `undefined`）で通るが、u7agent のツールは使わない。ツールのパラメータは JSON Schema で表せる範囲だけで書く。

アプリ既定の Effort は 設定 → モデル（`/settings/models`）の「既定 Effort」で保存し、`model_settings.defaultThinkingLevel` に残す。未設定のときは `PI_THINKING` → `medium` の順で決まる（環境変数だけで運用を続けられる）。保存値が既定モデルの扱えない段階でも保存は許し、セッション作成時に SDK が補正する（既定モデルを選び直すたびに Effort を書き換えないため）。

`thinkingLevel` の非対応値は SDK がモデル能力で補正する（BFF では模倣しない）。

## セッション作成時の解決

新規チャットの初期値は項目別に「作成時のチャット指定 → エージェント定義 → アプリ既定」の順で `SessionStore.create()` が解決し、`createAgentSession()` へ渡す。

```
POST /api/sessions { model?, thinkingLevel? }
  └─ create(): request ?? agent def ?? undefined (undefined はランタイムのアプリ既定。未設定なら 503)
       └─ pi.createSession(): available と厳密照合してから SDK 作成 (不在は 400 / 候補ゼロは 503)
```

## 復元時の解決

保存済みセッションを開くとき（BFF 再起動後・sweep 後の復元）は、保存値（`session.jsonl` の最後の `model_change` → meta の `model`）を `availableModels`（利用可能なモデルで絞った候補）と厳密照合し、候補があればそれを、無ければアプリ既定を使って `createAgentSession()` に渡す（アプリ既定も未設定なら復元は 503 になる）。`model` を明示しない SDK の自動復元は選択リストの絞り込みを迂回するため使わない。

- フォールバックしたときは実効モデルを `model_change` entry へ追記して保存し、meta の `model` も更新する。元モデルが後で候補に戻っても、続きを別モデルで進めたセッションは元へ戻らない
- 利用可能なモデルが 1 つも無いときはセッションを開く要求を 503 で拒否し、一覧（meta）からは消さない
- 設定 → モデルでキーを削除した provider の会話も同じ規則で解決する。未ロードの会話は次の復元時に候補が無ければアプリ既定へフォールバックし、フォールバックした実効値を保存する（アプリ既定が未設定だとフォールバック先が無く、設定 → モデル で既定を選ぶまで開けない）
- Effort は JSONL の最後の `thinking_level_change` を使い、現在のモデル能力で clamp する（clamp は決定的なので補正後の値を entry へ必ず追記する必要はない）。記録が無い会話はアプリ既定の Effort を使う。payload には SDK が持つ実効値を返す

## チャット単位の変更

`PATCH /api/sessions/:id/settings` は同じ SDK セッション・履歴・タイトルを保つ。

1. 実行中・キューあり・SDK 非 idle・設定変更中なら 409（変更前にフラグを同期的に予約する）。
2. モデルは available と厳密照合（不在は 400）。
3. モデルだけの変更では、変更前の実効 `thinkingLevel` を退避して `setModel(model, {persist:false})` の後に再適用する（SDK のモデル切替既定に任せない）。両方指定時は要求値を再適用する。
4. `finally` でフラグを解除し、SDK 補正後の実効値で `resync` イベントを記録して返す。

送信（`POST /api/sessions/:id/messages`）は text だけを受け取り、モデルはそのセッションの SDK セッションが持つ実効値（`session.model`）で決まる。送信ごとのモデル指定は無いため、入力欄の表示と実際の送信先が食い違わないよう、クライアントは選択中セッションの実効モデルだけを表示する。履歴の assistant ヘッダーは、その応答を生成したモデル（SDK がメッセージへ記録した `provider/model`）を表示し、現在のセッション値では補わない（切替前の応答に切替後のモデルを付けない）。表示名は health の `modelOptions` から引き、引けなければ `provider/id` を出す。`model` が `null` の履歴は `モデル不明`、未指定（ライブの `assistant_end` 前）は出さない。完全な `provider/id` はラベルの `title` にだけ出す。

エージェント定義の Model / Effort（`agent.model` / `agent.thinkingLevel`）はセッション作成時の初期値にだけ使い、既存チャットへ遡及しない（[api-catalog.md](api-catalog.md)）。

## 既存の会話への影響（認証の変更）

設定 → モデルからAPIキーを登録・削除しても、**起動中のセッションのモデルは自動で切り替えない**。

- 削除した provider のキーだけで認証していた会話は、次回の送信が認証で失敗しうる（環境変数や `auth.json` の認証があればそちらが使われる）
- 未ロードの会話は復元時に上の「復元時の解決」を通るため、利用可能なモデルの候補が無ければ別のモデルへ落ちる。このとき切替は `model_change` へ保存され、元に戻らない
- `applied_unsynced`（保存済み・未反映）の間は、available が古いまま公開 state に残りうる。実際の送信は SDK が持つ認証に従うため、選択中モデルの送信が失敗する可能性がある（設定 → モデルに警告と再同期の導線を出す）

## 既存の会話への影響（カスタムプロバイダーの定義の変更）

カスタムプロバイダーの作成・更新・再同期は、そのモデルを使う読み込み済みの会話にも反映する。BFF が `registerProvider()` を直接呼ぶと SDK は読み込み済み session のモデルを引き直さず、Effort の候補と送る内容が古いままになるため、BFF が差し替える（`SessionStore.syncModelDefinitions()`）。

- 会話の作成・復元・エージェント交代・モデル切り替えの途中で定義が変わった場合は、できあがった session を公開する時点で揃える。作成・復元・交代の Effort は、旧い定義で寄せた値ではなく、寄せる前の指定（アプリ既定を含む）を新しい定義で解く
- 定義の中身が変わった会話には、Effort が同じでも `resync` を配る（`contextWindow` の使用率など）
- 実行中の会話は走っているランを変えない。実行・圧縮・設定変更・移動などが終わるまで BFF が見直し、終わった時点で差し替えて `resync` を配る。その前に始まる送信・Effort 変更・圧縮は、入口で差し替える
- 新しい定義で扱えない Effort は SDK が寄せ、会話の記録にも残る。定義を戻しても元の段階へは戻らない
- 削除した provider の会話と、カスタムプロバイダー以外のモデルは差し替えない

## クライアント側の表示

モデル候補とアプリ既定モデルは 設定 → モデル の「モデルを選ぶ」タブで編集する（候補は常に明示リスト。認証済み provider のモデルのチェック・既定モデルの選択・カタログ外の残存エントリの削除。認証が無い provider の選択は候補に行に出さず下書きからも落とす。空の選択は保存不可で、旧・制限なしの保存値は利用可能な全モデルを選択済みとして表示する）。保存すると health とカタログを取り直し、未作成チャットの候補が追随する。開いている会話のモデルは切り替えない（[model-settings.md](model-settings.md#クライアント)）。

入力欄の Model / Effort ピッカーは `Composer` に置き、入口は入力欄の上の状態行に出す（`Composer` が `client/src/components/composer/ModelEffortControls.tsx` のトリガーを `client/src/components/composer/ComposerStatus.tsx` のスロットへ渡す）。セッションがあれば `resync` で受け取った実効値、未作成のチャットでは「作成前の選択 → 選択中エージェントの定義 → health のアプリ既定」をサーバーと同じ優先順位で表示する（導出は `client/src/lib/composerSettings.ts`）。未作成チャットの Effort は、そのチャットが使うモデルの `thinkingLevels` へ SDK の `clampThinkingLevel` と同じ規則（要求より上へ探し、無ければ下へ探す）で寄せてから表示する（`clampEffortLevel()`）。扱えない段階を情報源が持つことがあるため（例: `low` / `high` / `max` だけのモデルに対するアプリ既定の `medium`。作成時に SDK が `high` へ補正する）、補正せずに出すと送信の前後で値が食い違う。選択肢は段階順を保ち（`effortChoices()`）、候補に無い現在値も `Max` より後ろへは置かない。セッションの実効値は SDK が補正済みなので触らない。health のアプリ既定も無いときは「未選択」と出し、送信を止めて設定先を示す。表示名は候補を引ければ `ModelOption.name`、引けなければ `provider/id`（`title` に残す）を使い、Effort も `- xHigh` のように右へ続けて出す（ラベルはピッカーと同じ `effortLabel()`。推論に対応しないモデルの実効 Effort は SDK が常に `off` を返すため出さない。モデル名が未解決のときも、付ける相手が無いので出さない）。表示が入口を兼ねるため、状態行の warn のトーン（`settings.modelWarning` があるとき、または「未選択」のとき）もトリガーが持つ。選べる候補が 1 件も無くモデルも未解決のときだけトリガーを無効にし（chevron を出さない）、理由は RuntimeAlert と入力欄の下の footnote が示す（footnote の理由は `defaultModelError` → `MODEL_UNSET_GUIDE` → `health.error` の順で、認証必須 / availability / 初期化失敗を含む。無効なトリガーは touch では hover も `title` も読めない）。ピッカーの選択肢のラベルは `client/src/lib/modelChoices.ts` が決め、`ModelOption.name` を基本に、同名が別 provider にもあるときだけ `name（provider）`、同じ provider 内でも id が割れるときは `name（provider/id）` を添える（トリガーの表示名はこの規則へ揃えない）。ピッカーを開いている間も表示は実効値のままで、変更したときは `resync` が返った時点で入れ替わる（クライアントでは楽観的に書き換えない。サーバーが SDK 補正後の値を返すまで実際の送信先と食い違い得るため）。生成中・キュー待ち・設定変更通信中は中の select を無効化し、設定変更通信中は送信も待たせる（入口は開けられる）。モデルが利用できない警告と送信できない理由は、ピッカーの開閉に関係なく入力欄の下に出る（警告があることはトリガーの warn 色が示す。開閉で footnote の行を消すとコンポーザーの高さが動くため、開いている間も popover 内の同じ文言と合わせて残す）。

Model / Effort の入力は、そのトリガーから開く popover に出し、desktop / singleColumn とも同じ経路にする。開閉でコンポーザーの高さが動かないよう、位置と大きさはスキル一覧と同じ `client/src/lib/popoverPlacement.ts` の計算を使い、注意文（`settings.modelWarning` / `settings.effortNotice`）も popover の中に出す（[ui-layout.md](ui-layout.md)）。**送信が成立した時点で畳む**（desktop も開いたままだと応答に被り、実行中はピッカーを無効化していて操作できないため。畳む合図は送信の成立 = `sending` の立ち上がりで、入力欄からの送信だけでなく再実行カードからの送信も同じ扱いにする。送信が成立しなかったときは `sending` が立たないので畳まない）。未作成チャットの手動選択（`preselection`、`client/src/hooks/preselection.ts`）は**未送信チャットの寿命に閉じる**。新しいチャットを開いたとき（`newChat()`）と選択中エージェントが変わったとき（設定での削除 → カタログ再取得の正規化を含み、同じ ID の再取得では捨てない）に捨て、セッション作成の応答による消費は要求時に読んだ世代のときだけ行う（応答待ちに別のチャットへ移って選び直した値を、遅れて届いた応答が消さない。通知の先行選択 `notifyCarry` と同じ形）。優先順位（作成前の選択 → エージェント定義 → health のアプリ既定）は変えない。

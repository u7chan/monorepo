# 画像生成（generate_image ツール）

チャットから画像を生成し、セッションの作業フォルダへ保存する。生成そのものは BFF が provider（v1 は OpenRouter）の画像専用 API（`POST {baseUrl}/images`）へ要求し、保存だけをサンドボックスの upload API へ委譲する（BFF は作業領域に触らない）。既存の画像を渡しての編集（image-to-image）は同じ `generate_image` の任意引数 `input_images` で行う（[参照画像による編集](#参照画像による編集)）。provider の APIキーは 設定 → コンテンツ生成（`/settings/content`）で登録し、アプリ DB の `content_settings` に**暗号化して**保存する（AEAD。AAD は `u7agent-app-secret:content_settings:apiKey`。[secrets.md](secrets.md#アプリ-db-に保存する-apiキーと-webhook-url)）。モデルの選択肢は OpenRouter の画像モデル API（`GET /api/v1/images/models`）を正とし、取得できないときは前回の成功（アプリ DB のキャッシュ）→ SDK 同梱の順に落ちる。保存名を決められない形式（svg など）しか返さないモデルは選択肢から外し、生成前にも止める（[保存できない形式のモデル](#保存できない形式のモデル)）。

- コンテンツ生成の共有キーと画像モデルを `provider_credentials` とは別に管理する。キーはTTS・[BGM](bgm-generation.md) と共有するが、会話プロバイダー登録済みキーは流用しない（別 provider のキーへ黙って切り替えない）。
- コンテンツ生成のゲートとエージェントの `toolNames` の積が有効なときだけ、モデルへ `generate_image` を見せる。未設定ならツール一覧に現れない。
- ツールは **BFF ローカル**（`server/src/image-tools.ts`）。サンドボックスのリモート定義ではなく、`createRemoteToolDefinitions` / `REMOTE_TOOL_NAMES` の外にあり、`PI_AGENT_TOOLS` の影響を受けない。エージェント定義の `toolNames` では外せる（[api-catalog.md](api-catalog.md#ツール許可リスト)）
- 保存は `workspace.uploadFile({ dir, name })`。`dir` は root 相対で渡す（BFF がセッション cwd を前置する 1 段。`projects.ts` の cwd 解決とは混ぜない）
- 設定画面は 設定 → コンテンツ生成（`/settings/content`）で操作する。API は [api-settings.md](api-settings.md#コンテンツ生成) を参照

## モデルカタログ

選択肢の正は OpenRouter の live 一覧（`GET https://openrouter.ai/api/v1/images/models`）。pi-ai 同梱のカタログは SDK のリリース時点のスナップショットで、live とずれる（追加されたモデルが出ない / `/images` に無い `openrouter/auto*` が混ざる）。一覧の取得・キャッシュは `server/src/content-model-catalog.ts`、画像モデルの宣言の解釈と絞り込みは `server/src/image-catalog.ts`。

| 出どころ (`catalogSource`) | いつ | `fetchedAt` |
| --- | --- | --- |
| `live` | このプロセスで取得に成功した（メモリ保持） | 取得時刻 |
| `stored` | 今回の起動では取れず、前回の成功を DB キャッシュから読んだ | 前回の取得時刻 |
| `sdk` | キャッシュも無く、SDK 同梱のカタログを使っている（ルーター用メタモデルは除外） | `null` |

- 取得は **API キーを使わない**（一覧 API は認証を見ないので、認証ヘッダも付けない）。キーの有無・有効性とは独立で、**キーの死活チェックには使えない**（無効なキーでも 200 が返る）
- 取得契機は 起動時（`content_settings` に行があるとき）/ 手動の [カタログ更新]。`GET /api/settings/content` はネットワークに触らず、メモリ上の現在値を返すだけ。キー保存にも紐づけない（設定の変更を外部 API の待ち時間へ巻き込まない）
- 手動の [カタログ更新] は、一覧と同時にコストマスタ（任意設定）から価格と `visible` も取る。未設定・OFF・取得失敗でも一覧の取得は従来どおりで、価格は `--` / 全件表示に倒れる（[content-cost.md](content-cost.md)）
- 期限（`server/src/content-model-catalog.ts`）を設け、リトライはしない。失敗は timeout / 混雑（429・5xx）/ 不明の固定文言へ分類し、上流の応答本文はログにも UI にも出さない
- 取得成功時だけ DB（`image_catalog`）へ `id` と表示名、あれば出力形式の宣言（`outputFormats`）と画像入力の宣言（`input`）、生成パラメータの宣言（`parameters`）を残す。失敗しても一覧は前のままで、`catalogSource` / `fetchedAt` も変えない
- 生成パラメータの宣言は `supported_parameters` から読み、名前を `aspect_ratio` / `resolution` / `quality` / `output_format` / `background` / `seed` に限る。descriptor は `enum`（`values`）/ `range`（`min` / `max`）/ `boolean` の 3 種類だけで、`boolean` は「そのパラメータを受け付ける」の意味（値そのものは送らない）。`seed` の値は 0 以上 2^31-1 以下の整数で、宣言がそれを超えていてもこの範囲に切る
- 宣言の読み取りは `server/src/images.ts` の `imageParameterDeclarationsOf()` 1 つを live とキャッシュの両方に使い、未知のキー・形違い・空の `values` は落とす（1 つも読めなければ「不明」）。`output_format` の値は保存できる形式（png / jpeg / webp）との積にし、積が空なら宣言なしに倒す（[保存できない形式のモデル](#保存できない形式のモデル)の判定と食い違わせない）
- 宣言の無い / 読めないモデルは「不明」として残し、旧キャッシュも同じく不明として読む。不明な値は画面に出さず、保存既定としても送らない。明示入力が不明ならその時点で 400 にする（`normalizeImageParameters()`）
- 画像入力の宣言は `architecture.input_modalities` と `supported_parameters.input_references`、`endpoints` から読む（[参照画像による編集](#参照画像による編集)）。宣言が無い / 形が違うモデルは「不明」として残し、旧キャッシュも「不明」として読む（新規生成は巻き添えにしない）
- live は `supported_parameters.output_format`（`{ type: "enum", values: ["png", ...] }`）に出力形式を宣言する。**保存できる形式（png / jpeg / webp）を 1 つも宣言していないモデルは一覧から落とす**（`recraft/*-vector` が `["svg"]` 単独でこれに当たる）。判定は `server/src/images.ts` の `isUnsaveableOutputOnly()` 1 つで、保存側の `imageExtensionFor()` と同じ表を見る（[保存できない形式のモデル](#保存できない形式のモデル)）
- 宣言が無い（フィールドが無い / `values` が配列でない）ときは形式「不明」として扱い、一覧の絞り込みも生成前ガードも動かさない。SDK 同梱カタログと、この項目より前に書かれたキャッシュがこれにあたる
- 形式の宣言と生成パラメータの宣言は一覧から落ちたモデルもメモリとキャッシュに残し、生成前ガードと同じ判定から引けるようにする（`ImageCatalog.outputFormatsOf()` / `ImageCatalog.parametersOf()`）。生成パラメータの宣言は画面が選択肢を描くために `image.models` の各要素へ `parameters` として載せ、画像入力の宣言はサーバー内の判定にだけ使うので載せない
- 起動時は先にキャッシュを読み、行があれば続けて live を試す。live が失敗しても「前回の一覧」から始められる
- SDK 同梱へ落ちるときは `openrouter/*`（= `openrouter/auto*`）を除く。画像専用 API に存在せず、選ぶと生成が 404 になる
- キャッシュは利用者データではなく派生データとして扱う。行が無い / 形が違う / JSON が壊れているときは「未取得」として読み、health の失敗にはしない（破損を DB 全体の失敗にしない。次の取得成功が行を上書きして直る）
- 生成は保存された id をそのまま `/images` へ送る。明示された生成パラメータだけを本文へ足し、未指定の値は送らない（provider の既定に任せる）。live カタログにしか無いモデルでも、SDK 同梱の一覧にあるかどうかでローカルには弾かない。SDK から借りるのは provider の `baseUrl` / ヘッダだけで、一覧にその id が無いときは同じ provider の先頭モデルをひな形にする（**provider 内で全モデルが同じ `baseUrl` / ヘッダを使う前提**。この前提が今も成り立つかは `server/test/images.test.ts` が SDK 同梱カタログで検査する。provider 内でモデルごとに送信先が異なる provider を足すときは、この流用を置き換えること。`server/src/images.ts`）

### 画面表示

モデル欄に由来と最終取得時刻を出す。`live` 以外は警告色で、前回の一覧 / SDK 同梱のどちらを見ているかを明示する（黙って古い一覧を見せない）。表示はプロバイダータブと同じ `MetaChip` のチップで、`live` は muted、それ以外は warn にする。文が長いためこのチップだけは折り返しを許す。段落のセマンティクス（暗黙の `paragraph` ロール）を残すために `<p>` で包み、`wrap` のチップは `inline-block max-w-full` で 1 つの枠のまま中で折り返す（inline のままだと行ごとに枠線が分断される）。

- `live`: 「モデル一覧は OpenRouter から取得しました（最終取得: 3時間前）」
- `stored`: 「OpenRouter から取得できなかったため、前回の一覧を表示しています（最終取得: …）」
- `sdk`: 「OpenRouter から取得できていないため、SDK の組み込み一覧を表示しています」
- [カタログ更新] は、取得対象の一覧を持っているタブのモデル節に置く（画像は生成元が OpenRouter のときだけ、音声は常に。BGM と履歴には出さない）。`POST /api/settings/content/catalog/refresh`（画像・音声・価格をまとめて取る）。**常に 200** で現在値を返し、今回の取得に失敗した系統だけ `errors.image` / `errors.speech` / `errors.cost` に固定文言を載せる。UI は一覧の失敗と価格の失敗を分けて「表示中の一覧 / 価格は変わりません」と出す。表示を作り直すだけの [再読み込み] は帯にだけ置く（[ui-layout.md](ui-layout.md#モードごとの構成)）
- 価格は `image.models[].prices` をそのまま整形し、モデル欄のチップと選択肢に出す。基本単価（`variant: ""`）を優先し、無いモデルだけ同じ unit の範囲を出す。`prices` が空なら `--`、宣言された `0` は `$0`。token 建ては 1 枚の実額ではない注記を添える（整形は `client/src/lib/contentSettings/image.ts` の `imagePriceDisplay()`）
- `visible: false` のモデルは選択肢から外す。保存中の値がそれに当たる場合は専用ラベルで選択肢に残し、「一覧に出していない・保存済み」の警告を出す（保存・試行は今までどおり通る）。一覧に載せなかった件数は「N 件は一覧に出していません」と注記する。コストマスタの ON/OFF と URL は画像・音声で共有するため**帯の左**に置き（入口は価格を出す面だけ）、OFF の間は価格のチップが `価格 --` に倒れ、「コスト表示は停止中（前回取得: …）」を出す（[content-cost.md](content-cost.md#画面表示)）

## 保存できない形式のモデル

SVG を返す vectorization モデル（`recraft/*-vector` など）は**製品として対応しない**。SVG は `RAW_IMAGE_CONTENT_TYPES` / client の `IMAGE_EXTENSIONS` / `fileKind.ts` / `agents.ts` の 4 箇所で意図的に締め出しており（同一オリジンでスクリプトが動くため）、保存・生成結果のプレビュー・raw 配信は開けない。**ファイルプレビューだけは例外**で、取得した本文を `<img>` の data URL にして画像として描く（raw を配らず、スクリプトも動かない。[file-preview.md](file-preview.md#svg-プレビュー)）。代わりに選択肢から外し、「保存名を決める段で初めて失敗して課金だけが残る」経路を閉じる。

- 判定規則: カタログが形式を宣言していて（`outputFormats` が空でなく）、その中に png / jpeg / webp が 1 つも無いときだけ「保存できない」と確定する。宣言なし・カタログに無い id は止めない（`isUnsaveableOutputOnly()`）
- 一覧: 上の判定に当たるモデルは `GET /api/settings/content` の `image.models` に出ない。UI から選べず、`PUT /api/settings/content/image` もカタログ外として 400 にする
- 生成前ガード: 保存済みの選択がそれに当たる場合（この変更より前に保存された行・古いキャッシュ由来）は、`ContentGenerationConfig.readOutputFormats` で宣言を引き、**provider の `/images` を叩く前に**ツールが throw する。課金は起きない
- 保存段での失敗（`imageExtensionFor()` の throw）は、ハイブリッドなモデルが svg を返したときなど**生成が完了した後**にだけ起きる。文言でクレジット消費済みであることを明示する

| 止めた場所 | 文言 |
| --- | --- |
| 生成前ガード | この画像モデルは png / jpeg / webp を返さないため、生成は行っていません（クレジットは消費していません）。設定 → コンテンツ生成 で別の画像モデルを選んでください |
| 保存段（`imageExtensionFor`） | 対応していない画像形式です: `<mimeType>`（生成は完了しており、クレジットは消費されています）。設定 → コンテンツ生成 で別の画像モデルを選んでください |

`output_format` も宣言があれば明示指定できる（宣言は保存できる形式との積だけを通す）。未指定なら本文へ載せず provider の既定に任せる。実行分類（`RunErrorCode` / `error-classify.ts`）に `output_format` 専用のコードは足さず、`unknown` のままにする。

### 残る穴

- live の取得が一度も成功せず SDK 同梱カタログへ落ちているときは形式宣言が読めず、絞り込みも生成前ガードも効かない（SDK の一覧に形式情報が無い）。[カタログ更新] か次の起動で live を取れれば解消する
- この変更より前に書かれた `image_catalog` のキャッシュも宣言を持たないため、一時的に vector モデルが出得る（次の live 取得成功が行を上書きして解消する）
- svg とラスタの両方を宣言するモデルは一覧に残るため、明示指定が無いまま svg が返れば保存段で失敗して課金だけが残る。今のカタログには該当が無く、既知の穴に留める

## 参照画像による編集

`generate_image` の任意引数 `input_images` で元画像を渡すと、BFF がサンドボックスから画像を取得し、検証して base64 data URL にし、`/images` の `input_references` として送る。保存は既存の `workspace.uploadFile()` で**別ファイル**として行い、元画像は上書き・移動しない。

```ts
{ prompt: string; path?: string; input_images?: string[] } // MVP は 1 枚だけ
```

- `input_images` を省略したときは従来どおりの新規生成で、送信 JSON に `input_references` を付けない（既存呼び出しの送信 JSON・保存・プレビューは不変）
- 空配列・空パス・2 枚以上・許可範囲外・形式違い・上限超過は、**provider を呼ぶ前に**拒む（課金は発生しない）
- 入力に指定できるのは、現在のセッション cwd 相対のパス（例: `generated/portrait.png`）と、`<attached_files>` に載る絶対パス（この会話の添付置き場）だけ。許可範囲は BFF が決め、サンドボックスは実パスが範囲内のときだけ返す。範囲はリクエストの `scope` として渡し、モデル引数からは足せない
- 許可範囲はセッション cwd と `sessionUploadsRel(id, spaceId)` の 2 つ（追加スペースでは保存先も変わる）。モデルへは作成 / 復元時に注入し、ツール実行のたびに読み直さない
- 形式は拡張子ではなく**実バイト**で判定し、PNG / JPEG / WebP だけを通す（自動リサイズ・変換はしない）。既存の生成ツールは明示 `path` の拡張子を実形式に合わせないため、`.jpg` に PNG バイトが入っていても受け付ける。無拡張子・`.bin` も実体が画像なら通る（ブラウザ向け raw 配信の拡張子 allowlist は広げない）
- 上限は 1 枚 10 MiB・40 メガピクセル（`server/src/image-format.ts`）。バイト数は Content-Length と実受信バイト数の両方で見る
- ヘッダ検証までで、深い破損は provider の入力エラーとして扱う（デコーダーは足さない）
- 元画像が読めないとき・形式が違うとき・能力が不明なときに、参照なしの新規生成や別モデルへの切替へはフォールバックしない

### 課金前の能力判定

参照画像を使う編集だけ、`/images` の前に次を確かめる。どれかで止まったら課金は発生せず、理由を返す。

1. モデル一覧の `architecture.input_modalities` に `image` が含まれる
2. モデル一覧の `supported_parameters.input_references` が 1 枚を許容する（range なら `min <= 1 <= max`）
3. `endpoints` が指す URL（無ければ `GET /api/v1/images/models/<id>/endpoints`）を編集実行時に取得し、**すべての** endpoint が `supported_parameters.input_references` で 1 枚を許容する

- 状態は「対応 / 非対応 / 不明」を区別する。宣言の不在・形違い・旧キャッシュは「不明」で、編集だけを止め、新規生成は止めない
- endpoint の取得は編集実行時だけ（起動時や `GET /api/settings/content` では通信しない）。認証ヘッダを付けず、期限はモデル一覧の取得と同じ。成功だけをプロセス内メモリに残し、失敗はキャッシュせず次の実行で引き直す
- endpoint 応答の形は、live で観測したとおり `{ id, endpoints: [...] }` を読む（各要素の `supported_parameters.input_references` が参照枚数の宣言）。トップレベルの `data[]` は live の応答には無いため依存しない。`data[]` だけを返す旧い形は後方互換として読み、`endpoints` が配列でなく `data` も無い（または空の）応答は契約外として「不明」に落とす
- endpoint 応答が `architecture` を持たないことは契約外にしない（モデル一覧側で確認する）。`input_references` の宣言が無い / 形が違う endpoint は「不明」として止める
- モデル名の固定対応表は持たない。`provider.only` によるルートの pin も行わない（対応 / 非対応が混在するモデルは編集対象外として案内する）
- 非対応 / 不明のときは別モデル・別キーへ自動で切り替えない

止めた理由（モデル宣言が非対応 / 不明、endpoint が 1 枚を受け付けない、endpoint の取得失敗・契約外）ごとの公開文言は `server/src/image-catalog.ts` の定数が正。どの文言も「編集は行っておらずクレジットは消費していない」ことを示し、同じ実行で参照を外した再生成や別モデルへの切替は行わない。テストは `server/test/image-catalog.test.ts` が固定する。

### 結果・ログの扱い

- ツール結果の先頭 2 行（モデル行・保存パス行）は編集でも変えない（クライアントの `generationInfo.ts` が読む接頭辞）。3 行目はパラメータ行で、編集元はその後に `編集元: <cwd 相対>` として足す（[ツールとプレビュー](#ツールとプレビュー)）
- 取得した画像の base64 / data URL は、ツール引数・結果・履歴・通常ログへ追加しない。provider のエラー本文は要求 JSON を反射でき、JSON の入れ子・URL エンコード・折り返しの表記を列挙して除去する方式は未知の表記で漏れる。そのため `input_images` を付けた要求が失敗したときは provider の自由文を返さず、分類と固定文言（`画像生成に失敗しました（原因不明）` など）だけを返す。参照画像が無い従来の失敗は今までどおりマスク済みの理由を添える
- `read` が返す画像 content（SDK が会話履歴へ記録する分）はこの保証の対象外で、従来どおり
- 入力画像は EXIF 等を含めて無変換で外部 provider へ送られる。ツール説明・`promptGuidelines`・system prompt にこの点と「利用者が明示した編集にだけ使う」ことを書く

### 編集の既知の制限

- 参照画像は編集のガイダンスで、人物・構図・変更対象外のピクセルの完全な保持は保証しない（品質の下限はモデル依存でテストできない）
- endpoint 確認を編集のたびに 1 往復入れるため、その取得に失敗すると編集できない（新規生成は影響を受けない）
- モデル一覧の取得が成功していない間（SDK 同梱カタログへ落ちている状態）は能力宣言が読めず、編集だけが止まり続ける。[カタログ更新] か次の起動で解消する
- 既存ファイルで拡張子と実体が食い違う場合に実バイトを正とするため、保存名と中身が一致しないファイルが入力として通る（表示・保存側の既存挙動を変えない範囲で許容する）

## 画像パラメータの既定

`generate_image` は引数が省略されたとき、設定画面で保存した既定を使う。既定は **モデル id（bare。`openai/gpt-image-2` のような形）をキーにした 1 つの JSON map** で、アプリ DB の `content_settings.imageParams` 1 列に持つ。画面が使う `provider/id` 形式ではなく、`PUT /api/settings/content/image` の `model` と同じ形にする（[persistence.md](persistence.md#アプリデータsqlite)）。

- 合成順は **明示引数 > 既定**で、キー単位でマージする。明示されたキーだけが既定を上書きし、指定していないキーは既定がそのまま残る
- 既定のうち **宣言に無いキー・宣言の外にある値はそのキーだけ落とす**。利用者が明示した値ではないので、生成は止めず provider の既定へ委ねる（保存後にカタログの宣言が変わっても生成を止めない）。**宣言が読めないモデルでは既定を 1 つも送らない**。明示引数の検証は従来どおりで、既定はその判定に影響しない
- 確定は provider を呼ぶ前に行い、結果本文のパラメータ行には合成後の実効値を書く（[ツールとプレビュー](#ツールとプレビュー)）
- Codex は既定を持たず、この map を共有しない（v1 の既定は OpenRouter だけ）。Codex の実行では保存済みの既定を送らない
- 保存は `PUT /api/settings/content/image` の `parameters` で行う。省略 = 据え置き / `{}` = そのモデルの既定を削除 / 値あり = 置き換えで、`model` を切り替えても他のモデルの既定は消さない。宣言外の値は 400 で保存しない（文言に値を反射するときは `#reflectedValue` を通す）。保存に失敗したときは既存の 503 `not_stored` に従う
- `GET /api/settings/content` の `image.parametersByModel` は保存済みの全エントリを返し、**各エントリをそのモデルの宣言で絞る**。現在のモデルの宣言で全エントリを絞ると、切替先の正当な値まで消える。宣言が読めないモデルのエントリは空にする（画面は欄を出さない）
- 空の map（全モデルの既定を消した状態）と NULL（一度も保存していない）は保存値として区別する。壊れた `imageParams` は利用者データなので未設定へ落とさず、行の破損として 503 にする
- キー削除は `content_settings` の行ごと消すため、保存した既定も一緒に消える（音声モデル / ボイスと同じ扱い。既知の制限）

## 保存先とパスの空間

| 空間 | 例 | 使う場所 |
| --- | --- | --- |
| cwd 相対 | `generated/cafe.png` | ツール引数 / 結果、`read`、Markdown 画像の src |
| root 相対 | `projects/u7agent/generated/cafe.png` | サンドボックス API（`dir`）、`GET /api/files`、raw URL |

- 既定の保存先はセッション cwd の `generated/<slug>.<ext>`。`<slug>` はプロンプトを `[a-z0-9-]` へ正規化した 40 文字まで（英数字が取れなければ `image-<ISO 日時>`）、`<ext>` は保存する mimeType から決める（png / jpeg / webp）
- `path` を明示したときは拡張子も含めてそのまま使う（mimeType で上書きしない）。親ディレクトリは upload が作る
- 同名のファイルがあっても上書きせず、サンドボックスが `-1` などの連番を付ける。ツール結果には**実際に保存された cwd 相対パス**を返す（root 相対は返さない。返すと `read` と Markdown 解決で二重に前置される）
- 拒否規則は write / edit と同じ思想で、`..` / 絶対パス / バックスラッシュ / 空の name（末尾 `/` を含む）を BFF が拒む。upload API は root 配下の任意ディレクトリへ書けるため、cwd 配下チェックは必ず BFF 側で行う
- 保存上限はサンドボックスの upload 既定（100 MiB）に従う

### 会話履歴を保つ生成手順

会話の画像はファイルへのライブ参照で、生成時点の画像バイトを保存するスナップショットではない。過去の表示を保つため、生成した一意ファイルは上書き・移動せずに残す。

- 本文の Markdown 画像には、**必ずツール結果が返した実際の保存パス**を使う。要求した `path` と結果が異なる場合も、結果のパスを正とする
- 既存の生成ファイルを上書きしない。`generate_image` は同名衝突時に新しい生成物へ `-1` などを付け、既存ファイルを保つ
- 固定名の「最新コピー」が必要なら、一意ファイルを残したまま `cp` で別の場所へ置く。会話が参照するファイルを `mv` で動かさない。本文には最新コピーではなく、一意ファイルのパスを使う

例えば結果が `generated/cafe-1.png` なら、本文は `![cafe](generated/cafe-1.png)` とし、固定名が必要な場合だけ次を実行する。

```bash
mkdir -p assets
cp generated/cafe-1.png assets/cafe-latest.png
```

`generated/cafe-1.png` はそのまま残す。最新コピー用の追加ツール引数は設けず、`path` の説明と system prompt のガイドラインでこの運用を指示する。参照元を別ツールで上書き・削除した場合の履歴保護は保証しない。

## 画像の生成元（provider）

画像の生成元は OpenRouter と Codex の 2 つで、既定は OpenRouter。設定で明示的に選んだ片方だけを使い、provider 間の自動フォールバック・自動再送はしない（片方の失敗を他方で隠さない。失敗の分類と文言は選んだ provider のものを返す）。

### 設定の持ち方

生成元は `content_settings` の 1 行に混ぜず、別テーブル `image_settings`（1 行）に置く。

- 既定は行が無いことで表し、既存環境は `provider = openrouter` として移行する（行を作らない。OpenRouter のモデルは `content_settings.imageModel` が正のままで、同じ値を 2 箇所へ写さない）
- Codex に切り替えても OpenRouter のキー・モデル・音声 / BGM の設定は消さない（戻せばそのまま使える）
- OpenRouter キーの削除は `content_settings` の行だけを消すため、`image_settings.provider` は残る（Codex の選択がキー削除で消えない）
- `codexParams` は将来の Codex 用パラメータの枠で、この版の API / 画面は読み書きしない（`PUT` のたびに値を保つだけ）。モデル別の生成パラメータの既定は `content_settings.imageParams` に置き、`image_settings` へは持たない（同じ既定を 2 箇所に持たない）。Codex の実行には既定を適用しない

### 認証と GET の純粋性

`GET /api/settings/content` は `image.provider` と `image.auth { state, kind }` を返すが、**保存値の読取だけで判定する**。OpenRouter は復号済みのキーがあるか、Codex は Pi の `auth.json` に保存された資格情報の種別と期限だけを見る（トークンの解決・更新・外部通信を GET で起こさない）。認証の値そのものは応答・ログ・health へ出さない。

- Codex の認証は、Pi の `auth.json` に保存された `openai-codex` の OAuth をそのまま使う。設定 → モデル（`/settings/models`）の「OpenAI Codex」行からサインイン / サインアウトでき、同じ agent dir を使う `pi /login` でも同じ `auth.json` に入る。同じ画面の「Sign in with ChatGPT」は `openai` の別の資格情報で、Codex の画像生成には使わない。`openai` と `openai-codex` は別キーなので併用できる。Codex CLI の `~/.codex/auth.json` も読まない。画像用の APIキーは要求しない
- サインインの確認だけを行うため、サインイン・サインアウトの後に設定画面を開き直す必要はない（ツール一覧の判定も保存値の読取だけを行う）

### 実行

```text
generate_image
  → 実行時に image_settings.provider を読む
      ├─ openrouter → 既存の /images
      └─ codex      → openai-codex の OAuth を解決 → Codex アダプタ
```

- `provider` はツール引数にしない（モデルに課金経路を選ばせない）。既存セッションでも、ツールが公開済みなら次の実行から新しい生成元を使う
- Codex の要求は SDK の `openai-codex` の chat モデルをルーティングにだけ使い、`tools` に `image_generation` を付けて `POST {baseUrl}/codex/responses` へ送る。画像は SSE の `image_generation_call` の `result`（base64）だけを使い、`content-type` の宣言には依存しない（実測で null だった）。応答に画像モデルは含まれない
- 期限は 5 分、画像の上限は 32 MiB、応答の上限は base64 を含めて 48 MiB とし、OpenRouter の値とは別に持つ（条件が違うため流用しない）
- Codex の `input_images` は、サンドボックスから読む前・送信する前に拒否する（参照なし生成へ黙ってフォールバックしない。課金しない）
- 認証切れ（401 / 403）・利用枠 / レート（429 / 5xx）・timeout・中断・unknown は固定文言へ分類し、provider の本文は返さない。**自動再送も別 provider / 別アカウントへの切り替えもしない**。timeout・中断の文言には利用枠が消費されている可能性を含める
- 認証を解決できないときも provider を呼ばず、サインイン案内の固定文言で止める（SDK の例外文言にはトークンが混ざり得るため外へ出さない）

### 結果表示

- 1 行目 `モデル:`、2 行目 `画像を生成して保存しました: <path>` は provider で変えない（クライアントの `generationInfo.ts` が先頭行を読む）
- OpenRouter は従来どおり `モデル: <id>`
- Codex は `モデル: Codex（画像モデル不明）` とし、4 行目に `プロバイダー: Codex` を置く（3 行目はパラメータ行で固定する）。ルーティングモデルを画像モデルとして出さない
- バッジ / キャプションは結果本文の 1 行目をそのまま表示するため、Codex の生成は「Codex（画像モデル不明）」と出る。旧履歴（OpenRouter の `モデル: <id>`）は同じ読み取りで変わらず読める

### 試行・ツール公開

- 試行（プレイグラウンド）は v1 では OpenRouter 固定。生成元が Codex のときは API と UI の両方で明示的に拒否し、押しても必ず失敗するボタンを作らない（認証世代を試行の再利用キーへ写す設計が別途必要なため。課金はしない）
- `content_trials` には生成元の列を持ち、同じ入力の再利用の照合にも含める。既存行は `NULL` を OpenRouter として読み、v1 の試行は OpenRouter だけを記録する
- 画像ツールの公開は**選択 provider の認証**で決める。OpenRouter はキー、Codex はサインインが必要で、止まっている理由を `no_key` / `no_auth` に分ける（APIキーを求めない provider でキー登録を促さない）。設定のトグルが OFF なら `app_disabled`。Codex は `content_settings` の行を要求しない（キー削除後もサインインだけで公開する）。サインインの期限切れは公開し、access token の更新は生成時の SDK の解決へ委ねる（ここで落とすと更新の機会が無くなる）。音声 / BGM は従来どおり OpenRouter のキーが要り、Codex の認証だけでは開かない

## 有効化（ゲート）

`content_settings` の行の有無と `enabled` 列がコンテンツ生成のゲートで、`PiBff.contentGenerationEnabled` と `PiBff.setContentGeneration()` がその写し先になる。公開時にはさらにエージェントの `toolNames` との積を取る。画像・TTS・BGMは同じゲートを共有する（**有効 / 無効は 1 つの列**。タブごとのトグルは持たない。3 つは同じ設定行と課金の枠を共有し、止めたい依存も同じため）。ただし画像は生成元ごとの認証も要る（[画像の生成元（provider）](#画像の生成元provider)）。

- `bootstrap.ts` は `AppDb.open()` の後、`ModelSettingsService.applyStored()` と同じ順序で `ContentSettingsService.applyStored()` を呼ぶ。行があり `enabled` が ON なら（キーをマスカーへ登録してから）有効化し、行が無ければ未設定、行があっても OFF なら停止のまま起動する
- キー登録・削除・有効 / 無効の API は**同じミューテーションロックの内側**で `setContentGeneration()` を更新する。次のセッション作成から効き、再起動は要らない。キー登録（上書き）は OFF を引き継ぎ、削除は行ごと消すため OFF も一緒に失われる（未設定へ戻る）
- ツール一覧はセッション作成時に固定する（新しい会話と復元から効く）。ON に戻しても、OFF の間に作った会話にはツールが無い（新しい会話で使う）。**OFF は実行時にも見る**ため、既存の live セッションでも次の呼び出しから `CONTENT_DISABLED_MESSAGE`（「コンテンツ生成は無効化されています。有効にするには 設定 → コンテンツ生成 を開いてください。」）で失敗し、provider を叩かない。キー未設定・削除後とは別の文言にし、キーの再登録を促さない
- `execute` は作成時のキーを握らず、毎回 `content_settings` を読み直す。未設定・削除後はキー無効エラーを返し、キーの変更・回転にも追随する
- ツール一覧の止まっている理由は分ける: 画像は OpenRouter のキーが無ければ `no_key`、Codex のサインインが無ければ `no_auth`、設定が OFF なら `app_disabled`。音声 / BGM は行が無ければ `no_key`、OFF なら `app_disabled`（[api-catalog.md](api-catalog.md#ツール許可リスト)）
- 音声の試行も OFF の間は課金しない（同じ文言の 400 を返し、画面は開始のボタンを止める。生成済みの音声の再生は課金しないため残す）
- pi ランタイム初期化に失敗したとき（`pi` が null）は `retainSecret` が no-op になり、キーを保護対象へ足せない。この状態のキー登録は model-settings と同じく 503 `not_stored` にする（DB へも書き込まない）

## 失敗の分類

SDK の画像 API 名と送信先は版で変わる（1.7.0 は `openrouter-images` が chat/completions、1.8.0 は `openrouter-images` が `POST /images` で、chat/completions 側は `openrouter-chat-images`）。名前に依存しないよう `server/src/images.ts` は SDK の `generateImages()` を通さず `POST {baseUrl}/images` を自分で叩き、status と本文も自分で読んで次で分類する。SDK は provider の `baseUrl` / ヘッダのひな形にだけ使い、送信する model id は要求のものをそのまま使う（一覧の正は live なので、SDK の一覧に無い id でもローカルでは弾かない。[モデルカタログ](#モデルカタログ)）。

- 非 2xx の status を分類の根拠にする。理由は本文の `error.message` を優先し、形が違うときだけ生テキストへ落とす（生テキストは非 2xx のみ）。**参照画像を付けた要求では provider の自由文を結果へ載せない**（下記）
- 期限は自前の `AbortController` + タイマーだけに掛ける。既定は 180 秒
- ユーザー中断は `signal.aborted` で `timedOut` と区別する。signal はそのまま fetch へ渡す
- 画像は `data[0].b64_json`。`media_type` は data の各件 → 応答全体の `media_type` → `image/png` の順に落とす
- 2xx でも画像が 0 件なら失敗として扱う（モデルへ「生成できた」と誤解させない）。理由は生の応答本文にはフォールバックせず、`error.message` があればマスクして添える

| 分類 | 条件 | 文言 |
| --- | --- | --- |
| `invalid_key` | 401 / 403 | 画像APIキーが無効です。設定を確認してください |
| `insufficient_credit` | 402 | 画像生成の残高が不足しています |
| `rate_limited` | 429 / 5xx | 画像生成が混雑しています（レート制限またはプロバイダー障害） |
| `timeout` | 自前タイマーの abort | 画像生成がタイムアウトしました |
| `aborted` | ユーザー中断 | 画像生成を中断しました |
| `unknown` | それ以外 | 画像生成に失敗しました（マスク済みの provider メッセージを 500 文字まで添える） |

要求の組み立てと分類はこの 1 箇所に閉じる。将来 OpenAI provider を足すときは `createImagesGenerator({ models })` の差し替えでカタログを足し、エンドポイント / 応答形と status の写像だけを provider ごとに増やす。

参照画像を渡したときも `/images` と応答の `data[].b64_json` / `media_type`、失敗の分類・期限・中断の扱いは変えない（OpenAI 直結 API の `/images/edits` や multipart は使わない）。

## キーの扱い

- キーは GET 応答・ログ・health・エラー文言に出さない。`PUT /api/settings/content/key` は **DB へ書く前に** `retainSecret()` でマスカーへ登録する。起動時も `applyStored()` が保存行のキーを登録する
- 削除・上書き後もプロセス生存中は保護対象から外さない（`session.jsonl` の再投影で旧キーを出さないため）
- ツール定義（BFF ローカル）は `wrapToolDefinitionWithSecretMasker` で包み、execute が throw する文言もマスカーを通す。DB の例外文言は `AppDb` の `sanitizeError` 境界でマスクしてから health / 503 へ出す
- キーの長さは 8..2048 文字（`provider_credentials` と同じ）。カタログ外のモデルと `openrouter` 以外の provider は 400

残存リスクは model-settings と同様で、キーは暗号文でアプリ DB に残るが、master key（`U7AGENT_SECRET_MASTER_KEY` / `_FILE`）を持つ者と稼働中の BFF は復号できる。master key をアプリ DB と別経路で管理し、ログイン認証のない BFF を LAN / インターネットへ公開しない。master key 未設定 / 不正の間は保存済みのキーを使えず、画面はキーの状態（保存済み / 利用可否 / 未評価）を固定文言で示す。キーが NULL（未設定）の行は `enabled` が ON でも生成ツールを開かない。既存の平文キーは v30 → v31 の移行で破棄され、再入力が必要。

## 設定画面

設定 → コンテンツ生成の「画像生成」タブ（`/settings/content`。既定。音声（TTS）は `/settings/content/speech`）。表示の正は `client/src/lib/contentSettings/image.ts` の純関数（モデルの宣言から入力欄を組み立てる規則は `client/src/lib/imageParameters.ts`）、取得と操作は `client/src/hooks/useContentSettings.ts`、描画は `client/src/components/content-settings/ContentSettingsTab.tsx`（タブの殻）と `client/src/components/content-settings/ImageProviderSection.tsx` / `ImageModelSection.tsx`（本文。singleColumn のモデル選択は `ImageModelPickerDialog.tsx`）、`client/src/components/ContentSettingsPage.tsx`（帯と共通の設定）に閉じる。本文は選択中の面だけを描く。

- タブは 画像生成 / 音声（TTS） / 音楽（BGM） / 履歴 の 4 つ。生成の 3 タブは「設定 + その場の 1 回の試行 + 直近の結果」だけを持ち、履歴は `/settings/content/history` の専用タブが全種別をまとめて見る。生成タブは開いている種別の一覧だけを取り、履歴タブは種別で絞らずに全種別を取る（`client/src/lib/settingsNav.ts` の `CONTENT_SUBSECTIONS`）
- **有効 / 無効とAPIキーは 3 種別共通なので、タブの外（帯の左）に置く。** 帯は「アプリ全体」の見出し + 有効 / 無効のスイッチ + `OpenRouter キー <状態> [登録 / 変更]` を持ち、どのタブでも同じ位置に出す（履歴タブでも止められる）。キーの入力は帯の [登録] / [変更] から中央モーダル（`client/src/components/content-settings/ContentKeyDialog.tsx`）で開き、帯の下へ横長に展開しない。状態の理由（未評価 / 復号失敗 / master key 未設定）と無効時の固定文言は、開かなくても読めるよう帯の直下に出す。行が無い（未設定）間は `PUT /api/settings/content` が 400 のため、スイッチ自体を出さない（キーは未設定のまま帯に出す）
- タブ固有の設定（モデル・ボイス・既定のパラメータ・コスト表示）は本文の「設定」の畳みに入れ、要約 1 行もタブ固有の値だけにする（有効 / 無効とキーは帯が常に出しているので混ぜない）。入れるものが無い面（生成元が Codex の画像タブ）では畳みごと出さない
- 未設定ではタブ行も本文のキー入力・設定の畳みも出さず、画像の生成元と試行の面を出す（理由は試行の面が持つ）。ただし試行の履歴があるとき、または履歴タブ（`/settings/content/history`）を直接開いたときはタブ行を出して履歴を読めるようにする（新規生成だけを止める）。`PUT /api/settings/content/image` は行が無いと 400 のため、モデル選択と削除はキー保存（`PUT /api/settings/content/key`）に成功してから現れる
- タブ行の下の provider 見出し（ロゴ + 表示名 + provider id + `画像 <n>` / `音声 <n>`）を出す。件数チップはタブ文脈でどちらの件数か分かるよう、面の名前を接頭する。ロゴは `client/src/components/ProviderIcon.tsx` の `providerIconKey()` で引き、表示名と id は `contentProviderId()` / `contentProviderLabel()` が決める。v1 は openrouter だけなので未設定（`null`）でも OpenRouter を出し、provider が増えれば `settings.provider` に追随して同じ見出しのロゴが切り替わる（対応表に無い provider は頭文字のタイルへ落ちる）。件数と登録状態のチップはプロバイダータブと同じ `MetaChip` を使う
- 登録状態バッジ（設定済み / 未設定 / 利用不可）は帯のキーの行に出す（プロバイダータブと同じ見た目。`contentKeyStatusBadge()`）。本文の見出しには重ねない（同じ状態を 1 画面に 2 回出さない）。キー欄の補足には provider 名（OpenRouter）を添え、モデル欄に出る `OpenAI: …` と混同させない
- キーの入力は `type="password"` / `autoComplete="off"` で、保存値を再表示しない（常に空から入力する）。入力モーダルは `client/src/components/content-settings/ContentKeyDialog.tsx`（`WorkDialog` の `wide`）が持ち、[保存] / [上書き保存] は成功したときだけ入力を消して閉じ、[削除] は共通の確認ダイアログ（`deleteContentKeyConfirmRequest()`。対象の provider は clamp した行に出す）の後に行ごと消して未設定へ戻す
- 本文の「設定」はタブ固有の値（選択中のモデル。音声はボイスも）を要約 1 行に畳み、[変更] で展開する。展開した中に 保存される設定（モデル・ボイス・既定のパラメータ・コスト表示）を置き、生成と結果を同じ画面に収める。開閉は高さの遷移（`Fold`）で見せ、中身は畳んでいる間も残す（inert で外すだけ。選択の下書きを開閉で捨てない）。入れるものが無い面（生成元が Codex の画像タブ）では畳みごと出さない
- **モデル選択は、desktop では検索付きの dropdown、singleColumn では全画面のピッカーで開く。** 候補・価格・並び順・検索の規則は共通で、開き方だけを分ける。singleColumn で dropdown を使わないのは、欄の上下の空きに高さが縛られた中に検索欄と並び順が重なって候補が数行に潰れ、開くたびに検索へ焦点が移ってソフトキーボードが立ち上がるため。ピッカーは開いた直後に検索へ焦点を置かず（初期焦点はヘッダーの閉じる）、検索ボタンを押したときだけ入力欄をヘッダーへ出して焦点を移し、その間は並び順の段を畳む（横向きでキーボードが出ても一覧に 2 行以上を残すため）。行の間は矢印キー（Home / End）で動き、Tab で入れる行は選択中の 1 行だけにする。**選択は下書きへ反映して閉じるだけで、保存は [保存] が担う**（閉じる / `Escape` は下書きも保存値も変えない）
- 有効 / 無効のトグルは**タブの外（帯の左）に 1 つだけ**置く（画像・音声・BGM・履歴のどのタブでも同じ位置）。OFF の間は API が返す `disabledMessage` を帯の直下に出す。行が無い（未設定）間は止める対象が無く `PUT /api/settings/content` も 400 のため、スイッチ自体を出さない。保存に成功したらエージェントのツール一覧を取り直す（エージェント編集のツール欄が取得時点のスナップショットを見るため）
- 生成タブは「設定に反映しない試行」の見出しの下に、入力・[試行する] / [中断]・注記・**直近の結果 1 件**を出す。プロンプトは保存値ではなく履歴に残し、開始と証拠は**画面の選択値（下書き優先）**から作る（保存前に [試行する] を押しても、画面に出ているモデルで走る）。保存されるモデルは [保存] で確定し、未保存の選択には「未保存」を出す
- 画像はプロンプトに加えて生成パラメータの下書きを持つ。下書きは保存せず、モデルを切り替えたら**新しい宣言に無いキーを state から落とす**（欄を隠すだけでは、隠れた値が要求に残って provider に 400 を返される）。落とすのは画面の state だけで、保存値には触らない
- 直近の結果は一覧の先頭（最新）1 件で、プレビュー（拡大）/ 再生・形式・実寸・サイズ・**画像のパラメータのチップ**・送った内容・ダウンロード・削除・[このモデルと設定を既定にする] を出す。チップは要約の `parameters` の明示値だけを `名前=値` で並べ、未指定は出さない（未指定を既定値として見せない）。送った内容は全文を取れるまでは抜粋と明示し、コピーを出さない（欠けた文面をコピーさせない）。実行中でも表示は送信時のスナップショットにし、入力欄へ戻す導線と再生成は履歴タブ（[この内容で編集] / [もう一度生成]）が担う
- 結果の**モデルかパラメータ**が保存値と違うときだけ、結果カードに [このモデルと設定を既定にする] を出す。押すと試行と同じモデルとパラメータ（音声はボイスも）を既定として保存し、画面の下書きを捨てて保存値と未保存の表示を追随させる。試行がパラメータ未指定で走っていたときは、そのモデルの既定を「既定なし」へ揃える（試行のスナップショットを正とし、現在の保存値と混ぜない）。同じときは出さず、宣言が変わって送れない値になった試行でも出さない（押しても保存できないボタンを作らない）。保存できなかったときは結果カードと設定の注記で知らせる（成功と同じ見た目にしない）。キー未設定の間は直近の結果だけを出し、この導線は保存フォームと同じく押せない（理由をカードに出す）
- 履歴タブは全種別の一覧 + 詳細。一覧は新しい順・月区切りで、種別 / モデル / 成功 / 失敗の絞り込み、[さらに読み込む]、[すべて削除] を持つ。行には状態・種別・モデル・所要時間・キー世代・本文の抜粋・成果物の形式 / サイズを出す。[すべて削除] は確認ダイアログを出し、絞り込み中の種別だけ（すべての種別を選んでいるときは全種別）を対象にする。実行中の行は削除できない（先に中断する）
- 履歴の詳細は、成果物（画像は拡大、音声 / BGM はプレイヤー）・**送ったプロンプトの全文とコピー**（全文を取れるまでは抜粋と明示し、コピーを出さない）・パラメータ（種別 / モデル / 形式 / 実寸 / サイズ / 所要 / 実行 / キー世代。音声はボイス / 話速 / 演技指示も。**画像は生成パラメータの全行**）・[この内容で編集]・[もう一度生成]・[削除] を出す。画像のパラメータ行は試行時のモデルの宣言に応じて並べ、未指定は「モデル既定（provider）」と書き、値は試行のスナップショットを正とする（現在の保存値と混ぜない）。[この内容で編集] は全文とパラメータの下書きを戻してその種別の生成タブを開き、[もう一度生成] は確認ダイアログを挟んで `force: true` と試行の `parameters` を送り、保存済み結果を無視して新しい試行として課金する（パラメータを落とすと同じ入力のやり直しにならない）。狭い幅は一覧 → 詳細の 1 画面遷移にし、詳細の先頭に [一覧へ] を置く
- 保存容量（保存済みの成果物の件数とバイト数。3 タブの合計）と警告は履歴タブに集約し、一覧の上に出す。生成タブは履歴への導線に件数と容量を出し、警告が出ているときだけ 1 行を添える。容量の件数は**保存済みの成果物**の数で履歴（試行）の件数ではない（履歴は失敗・中止・中断も含み、削除で減る）ため、その違いを文言で示す
- 試行（`POST /api/settings/content/trials`）は種別ごとに同時 1 本で、実行中は主ボタンを無効にする。画面を離れても続き、戻ると結果が出る。中止は明示の [中断] だけで、遅れて届いた結果は破棄する（契約は [api-settings.md](api-settings.md#試行ジョブ)）。**同じ入力の保存済み成功があり、現在のキー世代で成果物ファイルが残っているときは課金せず、その結果を表示する（[試行する] は `force` を送らない）。履歴の [もう一度生成] だけが `force: true` で保存済み結果を無視し、新しい試行として課金する**
- 一覧の取得中に開始 / 中断したときは、その取得の応答で画面を巻き戻さない（開始した実行中の行を消さず、ポーリングも続ける）。応答の取捨は要求の世代で行い、操作の後に一覧を取り直して保存容量まで揃える（`client/src/lib/contentTrialsStore.ts`）
- 実行中のポーリングは `?state=running` の行だけを取り、履歴のページを取り直さない。実行中だった行がその応答から消えたら、その行だけ `GET .../trials/:id` で確定させる（要約のまま実行中で残さない）。詳細の取得が失敗したときは 404 だけを行の消失として扱い、通信断・5xx では行と選択を残して次のポーリングで取り直す（1 回の失敗で実行中の行とポーリングを失わない）
- 一覧は**要約**で、行は本文の抜粋を出す。直近の結果と履歴の詳細は `GET /api/settings/content/trials/:id` で全文（本文・演技指示）を取り、[この内容で編集] / [もう一度生成] も全文を取ってから動かす（抜粋を送って本文を変えない。契約は [api-settings.md](api-settings.md#試行ジョブ)）
- 一覧は生成タブでは開いている種別だけ、履歴タブでは全種別を先頭ページから取る（未設定で履歴だけを見せる間は、タブを出すために種別で絞らない）。タブの印は、生成タブが自分の種別の実行中 / 新着を出し、履歴タブは全種別の実行中 / 新着を 1 つの印にまとめる。履歴タブを開いたら全種別の新着を消す
- 成果物はアプリデータ領域の兄弟 `PI_SESSION_STORE/trials/<trialId>.<ext>` に置き、配信は trial id だけの同 origin ルート（`GET /api/settings/content/trials/:id/raw`）にする。CSP は緩めない（`blob:` を使わない）。ダウンロードは同じルートの `?download=1`
- 保存容量が目安を超えたときの警告は、一覧の応答の `artifactWarning` のしきい値と判定だけで出し、画面にしきい値を持たない。応答が `artifactWarning` を返さないときは警告しない。server は自動削除しないため、消すかどうかは利用者が決める（[api-settings.md](api-settings.md#試行ジョブ)）
- 試行の操作（開始 / 中断 / 削除 / 一覧の取得失敗）の注記は試行の面（生成タブ・履歴タブ）の中だけに出す。設定の注記（キーの保存・カタログの再取得）とは行を分け、片方が他方を隠さない。開始の拒否は理由ごとに文言を変え、空き不足（503 `disk_shortage`）は**行も課金も作らない拒否**として、課金済みの `storage` の失敗と混ぜない。空き不足は再利用（200 `reused: true`）を妨げないため、再利用の注記はそのまま出す（[api-settings.md](api-settings.md#試行ジョブ)）
- 削除（個別 / すべて）の後は一覧を取り直す。保存容量は一覧の応答にしか載らないため、行だけをローカルから除くと画面の容量が古いまま残る
- 結果を保存できなかった成功は成功として見せず、分類 `storage` と「課金済み」を出す。段階 1 の行（`artifactState: none`）は「記録のみ」のままで、再生・ダウンロードの対象外
- キーの有効性は緑のバッジにしない。モデル選択の直下に「この画面での最終成功: …」「未確認」「直近の失敗（分類 + 時刻）」を出す。数えるのは**現在のキー世代（`keyEpoch`）と画面で選択中のモデルの成功だけ**で、旧キー・別モデルの実績は履歴に残すが証拠にしない（履歴の行には「旧キー」と出す）。チャットの生成は含めない。専用のキー確認ボタンも作らない
- 履歴は時間ベースで自動削除しない。履歴タブで全件を読み進め、個別削除と [すべて削除] は**終端状態だけ**を対象にする。キー未設定・runtime 不可・全体 OFF でも履歴は閲覧・削除でき、止まるのは新規生成だけ
- モデルは自前の listbox（`SelectMenu`）でカタログから 1 件選ぶ。開くと検索でき、行はベンダー名の見出しの下に並び、価格は右端に出る。「ベンダー / 価格」の並び替えを持ち、価格順は単価の単位（1 枚 / 1 MP / 1M token / 1 回）ごと見出しを分ける（単位が違う単価は同じ数字として比べられない。不明は末尾の「価格不明」）。保存済みのモデルがカタログに無いときは「（カタログ外）」として現在の id を一覧に残す（何が保存されているかを見失わせない）
- モデル選択の下に、そのモデルの宣言に応じた**既定のパラメータ**（`enum` は選択、`seed` は整数）を置く。未指定は「既定なし（provider 既定）」として見せ、宣言に無いパラメータの欄は出さない（不明を既定として見せない）。[保存] は `{ provider, model, parameters }` を 1 回の PUT で送り、**編集が 1 つでもあればそのモデルの全項目**を、編集が無ければ `parameters` を省略する。PUT は部分更新ではないため、`{}` を送るのは [既定を解除] だけにして、切替先モデルの既定を意図せず消さない。モデルだけ・パラメータだけのどちらの変更でも [保存] を押せる（判定はモデルの差分だけを見ない）
- 既定の下書きは編集したモデルと組で持つ。モデルを切り替えたら切替先の既定を `parametersByModel` から引き直し、前のモデルの値（宣言に無いキーを含む）を表示にも保存にも持ち越さない。保存に成功したら下書きを捨て、画面の値と未保存の表示を保存値へ追随させる（結果カードの導線と同じ経路）。試行の入力と既定は双方向に同期させず、既定へ上げるのは明示操作だけにする
- 生成パラメータの入力は試行の面に置き、モデルの宣言から作る。`enum` は選択欄（先頭の選択肢が「モデル既定（provider）」＝未指定）にし、`seed` は整数入力にする。値の語彙が読めない宣言（`boolean` と `seed` 以外の `range`）と、宣言の無いパラメータは欄にしない（不明を既定として見せない）。空欄の値は provider の既定に任せ、[既定に戻す] で 1 項目ずつ戻せる。宣言の外の値は試行の開始前にクライアント側で停め、クレジットを消費しない。キーと値は provider の語彙のまま出し、日本語ラベルへは寄せない（provider 名は見出しにあるため繰り返さない）
- 注意書きは詳細の上部で既定に畳んで出す（1 行の要点 + 展開で全文。暗号化して保存・再表示しない・master key 未設定では使えない・ログイン無しで公開しない・有効性は保存時に見ない・キーは 8 文字以上・プロバイダー登録キーとは別管理）。下部に「保存したキーは新しい会話から使える（ツール一覧はセッション作成時に固定）」と、生成物の保存先（作業フォルダの `generated/`）を注記する
- `runtimeAvailable: false` のときはキー登録・上書き・削除を disable し、プロバイダータブと同じ理由（サーバーの起動ログ）を出す。モデルの変更は SDK に触れないため残す。変更系の 503 `state: "not_stored"` は「変更は保存されていません。」を付けて画面の注記へ出す
- 画面の [再読み込み] はこの画面の設定と試行の一覧を取り直す（設定 → モデルの [再読み込み] はモデル側だけを取り直す）。キーの登録・削除は再起動を待たず、次に作るセッションから効く
- タブの印は 実行中（accent の点 + pulse）> 新着結果（warn の点。そのタブを開いたら消える）の順に 1 つだけ出す。新着結果にするのは見ていないタブで `succeeded` / `failed` に終端した行だけで、利用者の中止・再起動による中断の行では点を出さない。読み上げ名も状態ごとに分ける（「画像生成（生成中）」など）。`prefers-reduced-motion` では pulse を止める

## ツールとプレビュー

- ツール引数は `prompt`（必須）、`path`（省略可、cwd 相対）、`input_images`（省略可、参照画像 1 枚）、生成パラメータ（省略可）。ツール説明と system prompt（`appendSystemPrompt` の画像生成行）に、生成物の場所と「本文には Markdown 画像で示す」ことを入れる
- 生成パラメータの引数は `aspect_ratio` / `resolution` / `quality` / `output_format` / `background` / `seed`。宣言に無いキー・宣言の外の値は provider を呼ぶ前に拒否し、文言に「クレジットは消費していません」を添える（宣言はカタログ、値の型と突き合わせは `server/src/images.ts` の純関数を正とする）。`seed` は 0 以上 2^31-1 以下の整数に限る。`output_format` は保存できる形式（png / jpeg / webp）との積だけを通す。`background: transparent` は実効の `output_format` が jpeg なら拒否し、`output_format` 未指定でも宣言に png / webp が 1 つも無ければ拒否する（宣言が読めないときだけ通す）
- Codex は画像モデルを持たず引数も受け付けないため、生成パラメータが指定されたら provider を呼ぶ前に拒否する（黙って捨てると結果本文と実際の要求が食い違う）
- 既定（保存値）は 設定 → コンテンツ生成（`/settings/content`）で保存した画像パラメータのうち、**保存中モデルのエントリ**を実行時に読む（`content_settings.imageParams`。bare なモデル id → 値の map）。合成は **明示引数 > 既定** のキー単位マージで、既定のうち **宣言に無いキー・宣言の外の値はそのキーだけ落とす**（利用者が明示した値ではないため、生成は止めず provider の既定へ委ねる）。宣言が読めないモデルでは既定を 1 つも送らない。Codex は既定を持たず、この map を共有しない（同じ既定を provider 間で混ぜない）
- 既定も引数と同じく provider を呼ぶ前に確定させ、**結果本文には合成後の実効値**を書く（既定を送ったのに結果本文が「指定なし」になる、といった食い違いを作らない）
- ツール説明と `promptGuidelines` に、生成パラメータは利用者が形・品質・形式を指定したときだけ入れることを書く（指定しなかったキーは保存済みの既定、既定も無ければ provider の既定に任せる）
- ツール結果本文は 1 行目モデル・2 行目保存パス・3 行目パラメータ（`<name>=<value>` を固定の並び順で並べる。未指定でも `パラメータ: 指定なし（モデル既定）` を出して位置を固定する）、`編集元:` はその後に置く。3 行目を固定するのは、クライアントの `generationInfo.ts` が結果本文の先頭 3 行だけを読むため（パラメータ行がモデル行・保存パス行を押し出さない）
- 本文に書くのは検証後の実効値で、要求した値と送信本文を食い違わせない（既定の適用が入る段でも同じ行に実効値を書く）
- ツール結果本文には保存パスと一緒に使用モデル（実行時に読んだ `model`。Codex は画像モデルが返らないため `Codex（画像モデル不明）` と `プロバイダー: Codex`）を行で残す。会話履歴は `session.jsonl` の `toolResult` の生 content を正とするため、別途 DB へは保存せず、ライブ・復元後の両方でツール履歴の出力から何で生成したかを追える。設定を変更した後の実行にはその時点のモデルが入る
- モデル行は結果本文の先頭に置く。投影（`toolResultSummary`）は先頭 900 文字（`SUMMARY_TEXT_MAX`）で切るため、長い `path` を指定しても表示からモデルが欠けないようにする
- 生成物の確認は `read`。SDK の `read` は画像を返せる
- チャットには生成画像の自動プレビューも出す（`client/src/components/chat/GenerationPreviewList.tsx`）。`generate_image` の成功カードから保存パスを読み、音声 / BGM のプレイヤーと同じ一覧に呼び出し順で並べて `ZoomableImage`（variant `markdown`、読み込み失敗時は画像を描画しない）で表示し、直下にキャプションを付ける。順序はバッジ行（本文の上）→ 本文 → プレビュー → メタ行で、音声の再生と同じ（[speech-generation.md](speech-generation.md#チャットのプレイヤー)）
- 同じターンの本文に同じ画像が Markdown 画像として書かれている場合、本文側を正として自動プレビューを出さない（二重に表示しない）。判定は描画と同じ Markdown 解析で本文の画像 src を拾い（コードブロックの中は除き、見出し・リスト・引用・表を含む）、root 相対へ解決して照合する（`client/src/lib/markdown/images.ts` の `markdownImageSources()` と `client/src/lib/generationInfo.ts` の `generationPreviewsOf()`）。ツール完了直後で本文にまだ画像が無い間は自動プレビューが出て、本文に画像が書かれると本文側の画像に移る
- 自動プレビューは音声プレイヤーと同じ条件で解決し、cwd / rootCwd が未取得、結果本文にモデル行が無い、保存パスが読めない、失敗したカードでは出さない。alt は「生成した画像」
- 本文の Markdown 画像は cwd 相対解決で行う。`![alt](generated/cafe.png)` を 1) `resolveFileRef(src, rootCwd, cwd)` → 2) `fileTreeFetchPath(cwd, resolved)` → 3) `fileRawUrl(rootRelative, imageVersion)` の 3 段で解決し、添付画像と同じ `ZoomableImage`（variant `markdown`）で表示する（[markdown.md](markdown.md#画像の-src-解決)）。解決できなければ従来どおり src をそのまま描く（外部 URL は CSP で読み込めない）
- raw URL の `v` は[document 内の共有採番](api-files.md#画像配信raw)で得る版。`ChatState.runEndSeq` の変化を合図に URL を変え、同一パスが差し替わっていてもブラウザの in-document 画像キャッシュを使わずに取り直す。これは現在のファイルへの追随であり、履歴を不変にするのは上記の[生成手順](#会話履歴を保つ生成手順)。添付画像はアップロードごとの一意名で不変なので版を付けない

### チャットのバッジ

結果本文のモデル行をクライアントが読んで、ツール履歴を展開しなくても何で生成したかが分かるようにする。抽出は `client/src/lib/generationInfo.ts` の純関数で、ライブも復元後も同じ本文（`ToolCard.output`）を入力にする（サーバー / DB / API は変えない）。

- ツール履歴のヘッダと行にモデルを出す。ヘッダは全行が同じモデルなら 1 つ、混在は 1 つにまとめて内訳を hover に置く（片方のモデルだけを見せない）。複数ツールの切り分けは行のチップが担う
- 本文の上に種類（画像 / 音声）・モデル・ボイス・保存パスを出す。そのターンに何を生成したかの要約はここが担い、ツール履歴との役割を分ける。件数の上限は設けず、狭い幅では折り返す（出し分けを増やさず、並びは呼び出し順のまま）
- ツール履歴の下端の罫線との間隔は本文の有無に依存させない（本文を持たないターンでも密着しない）
- チップとバッジの値は結果本文の生の値（実行に使った id）で、カタログの表示名へは解決しない（[非ゴール](#非ゴール)）。読むのは結果本文の先頭の数行だけで、モデル行が投影（先頭 900 文字）の切詰めで欠けない位置にある前提を使う
- 改行で終わっていない行は値にしない。投影で切られた行の断片（ファイル名を失った保存パスなど）を実パスとして出さないためで、この場合モデルだけを出し、保存パスは出さない
- 出さない条件: 対象ツール以外、結果本文にモデル行が無い（モデル行を書く前のセッション）、失敗したカード（throw は結果本文を残さない）、実行中（結果が届くまでモデルは確定しない）。値が読めないときに「不明」のような行を足さない
- 同じカードが 2 つのバブルに現れない（`client/src/hooks/chatCards.ts` がツールカードのバブルを固定する）ため、バブル横断の重複排除は入れない
- 「ツール履歴をすべてコピー」の本文は変えない（args / output の生テキストと `#N` の対応を保つ）

### 生成物のキャプション

生成した画像の直下に、使用モデルと保存パスを出す（音声はプレイヤーの直下に同じ見たまで出す。[speech-generation.md](speech-generation.md#チャットのプレイヤー)）。バッジが本文の上に出るのに対し、こちらは生成物そのものの直下に出る（`client/src/components/GenerationCaption.tsx`）。

- 対応付けの単位はターン（user バブルの次から次の user バブルまで）。生成カードの保存パスを root 相対へ解決した表を作り、そのターンの各バブルへ配る（`client/src/lib/generationInfo.ts` の `generationCaptionsOf`）。履歴の投影は**本文を持たない** assistant message を表示せず、その tool call を次の表示 message へ繰り上げる（`carriedTools`）ため、カードが前のバブルに残るのは本文と tool call を同居させた assistant message の後ろに最終本文の message が続く場合になる。繰り上げ先がターン内に無いときは同じターンの本文なし応答のツールを最後の 1 item にまとめる。どちらでも対応が取れるよう、バブル内では閉じない（ライブと復元で同じ見えにする）
- 画像は本文の段落の中の **Markdown の `![alt](src)`** だけに出す（生 HTML の `<img>` は [拡大表示](markdown.md#画像の拡大表示)の対象だが、キャプションは持たない）。`src` は cwd 相対で書かれるため、`generated/x.png` と `./generated/x.png` の差では落とさない（[markdown.md](markdown.md#画像の-src-解決) の解決結果で引く）
- 見た目はアイコン + モデル（音声はボイスも）+ 保存パスで、パスは結果本文の cwd 相対のまま。長い値は省略し、全文は `title` に置く
- 画像の読み込みに失敗しても、対応が取れていればキャプションは出す（画像自体は自動プレビュー側で描画しない。[画像の拡大表示](markdown.md#画像の拡大表示)）
- 出さない条件: 対応が取れない画像（別のターンでの再掲・`cp` したコピー・リネーム後・外部 URL）、見出し / 表のセル / 引用の中、リンクの中の画像、添付画像、保存パスが結果本文に無いカード（モデル行を書く前のセッション / 投影で切れた）、`cwd` が未取得（画像の src も解決できない）

## API

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/settings/content` | `configured` / `provider` / `runtimeAvailable` / `image`（`model` / `provider` / `auth` / `models`（カタログ。Codex は空配列）/ `catalogSource` / `fetchedAt` / `parametersByModel`（保存した生成パラメータの既定。**各エントリをそのモデルの宣言で絞る**））。キーもトークンも返さない |
| PUT | `/api/settings/content/image` | `{ provider, model, parameters? }`。キーを保持したまま画像モデルの選択を更新（行が無ければ 400）。`parameters` は省略 = 据え置き / `{}` = そのモデルの既定を削除 / 値あり = 置き換えで、宣言外の値は 400（保存しない） [画像パラメータの既定](#画像パラメータの既定) |
| PUT | `/api/settings/content/image/provider` | `{ provider }`。画像の生成元を切り替える。キー登録を伴わないため行が無くても受け付ける（[画像の生成元（provider）](#画像の生成元provider)） |
| PUT | `/api/settings/content/key` | `{ apiKey }`。登録・上書き（行が無ければ既定 provider / model で作成） |
| DELETE | `/api/settings/content/key` | 行ごと削除（未設定へ戻す。冪等） |
| POST | `/api/settings/content/catalog/refresh` | 手動の [カタログ更新]。画像・音声の一覧と価格をまとめて取り直し、常に 200 で現在値 + `errors`（系統別）を返す（失敗時も前の一覧と価格を返す） |

- `catalogSource` は `live` / `stored` / `sdk` で、`image.models` の出どころを表す（[モデルカタログ](#モデルカタログ)）。`live` 以外は取得に失敗している状態で、`fetchedAt` は最後に live を取得できた時刻（`sdk` のときは `null`）

- 変更系の応答は GET と同じ形 + `state: "applied"`。SDK への反映が無いため `applied_unsynced` は無い。DB 書込に失敗したときだけ 503 `{ error, state: "not_stored" }`
- キー登録の既定は provider `openrouter` / model `openai/gpt-image-2`（直後に画面から変更できる）
- 詳細と例は [api-settings.md](api-settings.md#コンテンツ生成)

## テスト

実 API は呼ばず、ダミーキー + stub provider / fake サンドボックスで検証する。

| テスト | 固定すること |
| --- | --- |
| `server/test/images.test.ts` | カタログ / `chat/completions` へ戻らないこと（`/images` の送信先・ヘッダ・本文）/ 明示された生成パラメータだけを本文へ足し、未指定なら従来と同一の本文になること / 宣言との突き合わせ（宣言に無いキー・宣言の外の値・不明を送らせない）/ `media_type` の落とし方 / 失敗分類（401・403・402・429・5xx・timeout・ユーザー中断・原因不明）/ 画像 0 件の失敗（2xx の生本文と `error.message`）/ provider メッセージのマスク / SDK 同梱カタログから `openrouter/*` を落とすこと / SDK 同梱の openrouter が provider 内で同じ `baseUrl` / ヘッダを使うこと（ひな形の流用の前提）/ SDK の一覧に無い id（live のみのモデル）も provider の URL で送ること / 参照画像ありの失敗では provider の自由文（plain / 1 段・2 段の JSON エスケープ / 折り返し base64）を返さず固定文言だけになること / 参照画像なしの失敗では従来どおり理由を添えること |
| `server/test/image-catalog.test.ts` | live の採用とキャッシュ保存（認証ヘッダを付けない / id と表示名と形式の宣言）/ 出力形式の取り込みと一覧の絞り込み（不明・形違いは落とさない）/ 宣言がキャッシュから読めること / 一覧から落ちた id の `outputFormatsOf` / 生成パラメータの宣言の取り込み（enum / range / boolean、未知キーの無視、壊れた descriptor、`seed` の上限、`output_format` の積）と `snapshot()` への掲載 / 一覧から落ちた id の `parametersOf` / 重複 id と表示名の欠落 / 失敗分類（429・5xx・契約外・空・timeout）と一覧の保持 / キャッシュの読込と live 失敗時の維持 / キャッシュの読取・保存失敗 |
| `server/test/image-tools.test.ts` | ツールの組み立て（有効時だけ）/ Codex の結果の先頭 4 行（モデル・保存パス・パラメータ・プロバイダー）と参照画像の課金前拒否・認証解決の失敗 / 明示された生成パラメータの送信本文への反映と、宣言外の課金前拒否（宣言に無いキー・宣言の外の値・`seed` の型 / `background: transparent` と jpeg・宣言に png / webp が無いモデル・宣言が読めないときは通す / Codex の引数拒否）/ 結果本文の 3 行目パラメータ行（未指定でも出す）と `編集元:` の位置 / 保存済みの既定を明示引数より弱くキー単位でマージし、宣言外のキーはそのキーだけ落とし、宣言が読めないモデルでは既定を送らないこと（結果本文には実効値） / Codex が既定を使わないこと / path の拒否規則 / slug と拡張子 / 結果パスの参照・一意ファイルの保持・最新コピーのガイドライン / 生成前ガード（保存できない形式だけを宣言したモデルで provider を叩かない・宣言なしと不明は止めない）/ 保存段の失敗文言（クレジット消費済み）/ root 相対への前置き / 同名衝突で実際の保存名と使用モデルを返す / 長い path でも投影の切詰めにモデルが残る / execute が毎回設定を読む / OFF の間は provider を叩かず固定文言で失敗し ON へ戻すと同じ定義で生成できる / throw のマスク / signal の伝播 |
| `server/test/codex-images.test.ts` | Codex アダプタの要求（`/codex/responses`・認証ヘッダ・`image_generation` ツール・ルーティングモデルは画像モデルにしない）/ SSE からの画像の取り出し（`output_item` と最終応答、`content-type` 非依存、`output_format` の写像）/ 失敗分類（401・403・429・5xx・timeout・中断・画像 0 件）/ 画像と応答の上限 / ルーティングモデルが無いときは呼ばない / `auth.json` の保存値だけでの認証状態（missing / configured / expired、壊れた保存値）/ JWT claim からの account id（読めないトークンは使わない） |
| `server/test/image-input.test.ts` | 参照画像のパス解決（cwd 相対 / 添付の絶対パス / 既定スペース・追加スペース・共有ディレクトリで起点がずれない）/ 拒否規則（`..`・範囲外・URL・data URL・バックスラッシュ・空）/ 実バイトの形式判定（PNG・JPEG・WebP、無拡張子・拡張子違い、壊れたヘッダ）/ 上限（10 MiB・40 メガピクセル）/ 入力の base64・data URL の除去 |
| `server/test/sandbox-image-input.test.ts` | `GET /v1/files/image-input` の許可範囲（scope 外・実在しない範囲・root 外 symlink）/ 実バイト判定 / 上限 413 / scope 数の上限 |
| `server/test/content-settings.test.ts` | GET / PUT / DELETE の契約、有効 / 無効の切替（キーと選択を保つ・行が無ければ 400・保存失敗は 503 で写しも変えない・キー上書きが OFF を引き継ぐ）、マスカー登録の順序、既定行、行が無い / provider / カタログ外の 400、runtime 無しの 503、DB 失敗の 503、起動時の適用（キャッシュ読込と、行があるときだけの live 取得）/ キー保存が取得を待たないこと / 再取得の失敗文言 / 注入する config の形式・パラメータ宣言 / 画像パラメータの既定の保存（モデルごと・2 回目以降も残る）、省略 / `{}` / 値ありの 3 通り、宣言外の 400 と文言のマスク、宣言が読めないモデルの扱い、`parametersByModel` のエントリごとの絞り込み |
| `server/test/content-settings-api.test.ts` | HTTP 契約と DB 例外のマスク、`PUT /api/settings/content` の有効 / 無効（行が無ければ 400）、起動時の有効化、キーが応答・health・ログへ出ないこと、カタログの出どころ / 統合 refresh の 200 と系統別 `errors` / `image.models` の形（価格・表示可否・メモは常に載り、宣言を持つモデルだけ `parameters` が加わる）/ `image.parametersByModel` と PUT の `parameters`（応答・GET・モデル切替で消えないこと・`{}` での削除・宣言外の 400）/ 壊れた `imageParams` の 503 `not_stored` |
| `server/test/content-trials.test.ts` / `server/test/content-trials-api.test.ts` | 試行の開始 / 取得 / キャンセル / 完了 / 失敗 / 中断の状態遷移と終端の不変性、完了直前のキャンセル、遅い結果の破棄、実行中の削除拒否、種別ごとの同時 1 本と provider が終わるまでのスロット保持、キャンセルで abort すること、起動時と一覧取得時の `running` → `interrupted`、終端の記録失敗からの再試行、close の中断、開始前の検証（未設定 / OFF / runtime 不可 / カタログ外 / 空・長すぎるプロンプト / 宣言外・宣言不明・透過できない形式の画像のパラメータ）、失敗文言のマスク、APIキーが応答・履歴に載らないこと、キー削除後も履歴を読めること、成果物の保存と `storage` の分類（課金済み）、保存できない形式・大きさの保存前拒否、同じ入力の再利用（現在のキー世代・成果物ファイルの存在、画像のパラメータの一致・不一致・未指定同士、provider を呼ばず新しい成功を記録しない）、`force` の新規生成、raw 配信の MIME と `nosniff` / `no-store` / `?download=1`、未知の id とパスを混ぜた要求の拒否、保存していない行の 404、成果物の削除、起動時の孤児掃除、実行中ジョブ（保存後・終端更新前）のファイルを消さないこと、一覧の取得中に確定したジョブの成果物を消さないこと（その後の raw 配信・容量・再利用も壊れないこと）、容量が保存済みの成功だけを数えること、時間ベースの自動削除が無いこと |
| `server/test/content-trial-artifacts.test.ts` | 保存できる形式の許可リスト（png / jpeg / webp と、svg / html / 不明 MIME の保存前拒否）、実バイトからの寸法、壊れた base64 と上限超過、保存名が `<trialId>.<ext>` に固定されること、置き場の外を指す名前の拒否、読み書き・削除・一覧 |
| `server/test/app-db.test.ts` | v7 → v8 / v8 → v9 の加算移行、v14 → v15 の改名（`image_settings` → `content_settings`、`model` → `imageModel`）、両テーブル併存時の読み先、v15 → v14 → v15 の往復、`content_settings` の CRUD、空文字行 = 未設定、`enabled` の列追加（既存行は ON）と往復、`image_catalog` の upsert と壊れた行（health を落とさない）、形式 / 画像入力 / 生成パラメータの宣言の往復と形違いの読み方、`content_settings.imageParams` の往復（空の map と NULL の区別）と v43 → v44 の加算移行、壊れた JSON の行の破損 |
| `client/test/imageModelPickerDialog.test.ts` / `client/test/visualViewportFit.test.ts` | singleColumn の全画面ピッカーの初期描画（検索欄を出さない・選択中の行・価格・長い名前を省略しない・並び順・閉じる）と、キーボードで縮んだ可視領域への収め方（縮み・スクロール・キーボード無し・拡大中） |
| `client/test/markdownImage.test.ts` | Markdown 画像の 3 段解決 / version が変わったときだけ解決 URL が変わること / App の `runEndSeq` 配線 / 解決できない src / `components/markdown/` が `client/src/api/http.ts` を import しないこと |
| `client/test/imageRefresh.test.ts` | 実フックの再描画安定性・更新時の URL 非衝突 / 実 Markdown と FileBrowser の再 mount が過去の URL を再利用しないこと（SSR） |
| `client/test/contentTrials.test.ts` | 状態ラベルと失敗分類の写像、証拠の相対時刻・所要時間、現在のキー世代と選択中モデル・保存済みの成功だけを数える証拠、失敗へのフォールバックと未確認、旧キーの行、面の状態の優先順位、開始を止める理由、タブの印の優先順位と読み上げ名、新着結果の判定（成功 / 失敗だけ）、試行の要求（`force` は [もう一度生成] だけ）と再生成の確認（送る内容・モデル・課金）、**画像の生成パラメータ**（カタログからの宣言の引き当て、入力欄の出し分け、モデル切替時の宣言外のキーの除去、明示値だけの要求と宣言外の値の課金前の拒否、履歴からの下書きの復元、結果のチップ、履歴の全行と未指定の表示、設定画面の注記）、実行中の有無、成果物の URL と要約（`none` の行は対象外）、履歴のモデル / 成功失敗の絞り込みと月区切り、ビューポートの既定選択、削除してから一覧を取り直す順序（容量の取り直し） |
| `client/test/contentTrialsStore.test.ts` | 一覧の取得中に開始 / 中断した試行の状態を、遅れて届いた一覧の応答が巻き戻さないこと（実行中の行が残り、ポーリング対象のまま）、開始の注記を取り直しの失敗で上書きしないこと、再利用の注記と行の差し替え、busy と失敗の注記、開いていないタブの新着の印、unmount 後の応答の破棄 |
| `client/test/trialDefault.test.ts` | 結果カードから既定へ保存する導線の表示条件（画像はモデルとパラメータ、音声はモデルとボイスが保存値と同じなら出さない、パラメータだけ違っても出す、本文を作れないモデル・宣言の外の値も出さない）と PUT の本文（そのモデルの全項目。試行が未指定なら `{}`）、保存後の値で導線が消え未保存にならないこと、保存中・失敗・例外の印と二重送信の抑止 |
| `client/test/contentSettings.test.ts` / `client/test/contentSettingsTab.test.ts` / `client/test/contentKeyDialog.test.ts` / `client/test/contentCostDialog.test.ts` / `client/test/contentSettingsPage.test.ts` | 選択肢（表示名の昇順・同名への id 添え・カタログ外の現在値）/ 価格の整形（基本単価優先・範囲・`--`・`$0`・token・未知の unit）と選択肢のサフィックス / `visible: false` の除外・保存値の専用ラベルと警告・件数の注記 / コストモーダル（OFF の非活性・停止中の由来・未設定との区別）/ 価格とリストの失敗を分けた注記 / 現在値と PUT の本文 / キーの欄（保存済みの上書き・削除、未設定の新規保存、runtime 不可・保存中・空入力で保存できないこと（下書きを入れて理由を切り分ける）、入力欄は下書きだけを映す）/ キーの登録状態バッジと provider の id・表示名 / 見出しの provider（ロゴ・未設定でも OpenRouter・対応表に無い provider は頭文字）と `画像 <n>` / `音声 <n>` のチップ / 一覧の出どころのチップと最終取得 / 再取得の注記 / 帯の左（有効 / 無効がどのタブでも 1 つ・未設定では出さない・無効時の固定文言・キー入力の既定の開閉・復号できない理由）/ 選んだ面だけの描画（設定済みは選んだ面の選択・キーを本文に出さない・[カタログ更新] の出し分け）/ 画像の生成パラメータの入力欄の出し分け（宣言が無ければ欄を出さない）、結果のチップ（明示値だけ）、履歴の行（未指定はモデル既定（provider））、宣言に応じた注記 / 既定のパラメータの入力欄の出し分けと現在値（保存済みの値・カタログ外の保存値・宣言が無ければ欄を出さない）、[保存] の本文（編集があれば全項目・無ければ省略）と宣言外の値の拒否、[既定を解除] が `{}` だけを送ること、モデル切替で前のモデルの値を送らないこと、パラメータだけ変えても [保存] を押せること、保存後の追随 |

## 非ゴール

- OpenAI provider の実装（OpenRouter の差し替え点だけ残す。Codex のアダプタは `server/src/codex-images.ts` に閉じる）
- キーの有効性のチェック（live カタログの取得は API キーを見ないため兼用できない。やるなら別 API）
- TTL / バックグラウンドでのカタログ自動再取得（契機は起動と手動 [カタログ更新] だけ）
- 価格や `visible` を理由にした生成の拒否・モデル切替（価格は表示だけ。[content-cost.md](content-cost.md)）
- プロバイダー登録済みキーの流用、エージェント単位の生成元の上書き
- 参照画像による**部分編集**（マスク / 領域指定 / レイヤー）。変更対象外のピクセルを厳密に保つことは保証しない（[参照画像による編集](#参照画像による編集)）
- 複数の参照画像、複数枚の出力、入力の自動縮小・自動変換、外部 URL を直接の入力にすること
- `provider.only` による endpoint の pin（対応 / 非対応が混在するモデルは編集対象外）
- 専用の編集ボタン・before/after 比較・画像版管理 UI（自然言語と既存のファイル保存・表示で行う）
- `size` の指定と複数枚生成、ツール結果への画像 content（解像度・品質・出力形式は宣言にあるものだけを対象にする。svg-only の除外と生成前ガードは [保存できない形式のモデル](#保存できない形式のモデル)）
- 生成結果としての SVG（vectorization）の保存・プレビュー・raw 配信。svg-only モデルを選択肢から外し、保存形式と同じく png / jpeg / webp だけを通す（[保存できない形式のモデル](#保存できない形式のモデル)）
- バッジのモデルを[カタログ](#モデルカタログ)の表示名へ解決すること。表示名はいつでも変わるので、履歴に残った実行時の id をそのまま出す
- 生成物のキャプションのための同一ファイル追跡（ハッシュや内容）。別ターンでの再掲・`cp` したコピー・リネーム後の画像には出ない（[生成物のキャプション](#生成物のキャプション)）
- キャプションからの追加の導線（クリックで設定を開く / モデルを切り替える）、動画・SVG へのキャプション、画像の alt 表示の変更
- 試行の成果物の保存・配信・再生・ダウンロード・保存容量の表示・同一入力の再利用（段階 2 以降。段階 1 は履歴の記録だけ）

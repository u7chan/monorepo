# Design System of Cost Master

cost-master の画面（`/`）の見た目の正。値は [src/client/styles.css](src/client/styles.css) の `--cm-` 変数と
一致させ、片方を変えたらもう片方も同じ PR で直す。

## 1. Visual Theme & Atmosphere

無彩色に近い緑みのグレーと、1 色の緑で組んだ静かな管理画面。u7agent-relay と openrouter-content-mcp に揃える。
見る人は 1 人で、月に数回、価格の確認と「一覧に出す / 出さない」の切り替えのために開く。
装飾を足さずに、安いモデルから順に、モデル名と単価を素早く拾えることを優先する。

- 背景は薄いグレー（`#f7f8f7`）、内容は 1px の枠線と角丸（`14px`）の白い面に載せ、影は付けない
- 1 モデルは 1 行。ツールバー・単位ごとの見出し・行を 1 枚の面にまとめ、行の間は 1px の線で分ける
- 文字はシステムフォントだけを使い、大きさと太さで階層を作る（色で作らない）
- 色の役割は 1 つずつ: 緑 = 一覧に出す / 成功 / フォーカス、黄 = 出さない、赤 = 失敗。ボタンは無彩色にする
- 状態は色だけで伝えない（スイッチの位置で示し、少数派の「出さない」だけ文言を添える。全行に「出す」を並べると見分けにくい）
- 種類（画像 / 音声）は文字とアイコンで示す。カテゴリ分けに状態色は使わない
- アイコンは線画だけにし、必ず文字と並べる（検索欄は `aria-label` とプレースホルダーで補う）
- 数値は `tabular-nums` で桁を揃え、行の単価は小数点の位置も揃える
- 動きは 200ms 以下で、状態の変化を追えるところにだけ付ける（読み込み中の点滅は例外）。`prefers-reduced-motion` では止める
- ライトとダークは別々に値を選び、どちらも文字のコントラスト 4.5:1 以上を確認する

## 2. Color Palette & Roles

コントラストは「ライト / ダーク」の順で、表の背景色に対する値（WCAG 2 の相対輝度で計算）。

### Surface & borders

- **Background** (`#f7f8f7` / dark `#0d110f`, `--cm-bg`): ページの地。
- **Surface** (`#ffffff` / dark `#161c18`, `--cm-surface`): モデル一覧、固定ツールバー、マスタの更新、検索欄、ボタンの面。
- **Subtle** (`#edf0ee` / dark `#222a25`, `--cm-subtle`): セグメントの溝、単価の内訳、版のバッジ、選択中のファイル、読み込み中の仮の行。
- **Thumb** (`#ffffff` / dark `#3d4942`, `--cm-thumb`): セグメントの選択中のつまみ。ダークは溝より明るくして選択位置を見せる。
- **Line** (`#dbe0dc` / dark `#2d3731`, `--cm-line`): 面の枠、行の区切り線、ボタンの枠。
- **Control line** (`#87918a` / dark `#6f7c74`, `--cm-control-line`): 検索欄の枠。Surface に対して 3.3:1 / 4.0:1（非テキストの 3:1 を満たす）。

### Text hierarchy

- **Ink** (`#17201b` / dark `#edf2ee`, `--cm-ink`): 本文、モデル名、単価。Surface に対して 16.7:1 / 15.3:1、Thumb に対して 16.7:1 / 8.3:1。
- **Muted** (`#58635c` / dark `#a3afa7`, `--cm-muted`): 提供元、補足、プレースホルダー、一覧に出さない行の名前と単価。Surface に対して 6.3:1 / 7.6:1、Background に対して 5.9:1 / 8.4:1、Subtle に対して 5.5:1 / 6.5:1。
- 文字に `opacity` を掛けて薄くしない（上の値が保てなくなる。無効状態のボタンとスイッチだけは例外）。弱めるときは Ink → Muted に色を替える。

### Interactive

- **Primary** (`#17201b` / dark `#edf2ee`, `--cm-primary`): 主ボタンと、押した状態の絞り込みの地。上の文字は **On primary** (`#ffffff` / dark `#17201b`, `--cm-on-primary`) で 16.7:1 / 14.7:1。
- **Accent** (`#15803d` / dark `#4ade80`, `--cm-accent`): フォーカスリング。Surface に対して 5.0:1 / 9.9:1、Background に対して 4.7:1 / 10.9:1。

### Status

- **Switch on** (`#15803d` / dark `#2c9a57`, `--cm-switch-on`): オンのスイッチの溝。Surface に対して 5.0:1 / 4.8:1。並ぶ数が多いので、ダークは Accent より暗くして単価より目立たせない。
- **Switch off** (`#87918a` / dark `#6f7c74`, `--cm-switch-off`): オフのスイッチの溝。Surface に対して 3.3:1 / 4.0:1。
- スイッチのつまみは両モードとも `#ffffff`。オンの溝に対して 5.0:1 / 3.6:1、オフの溝に対して 3.3:1 / 4.4:1。
- **OK** (`#166534` / dark `#6ee7a0`, `--cm-ok`): 成功の通知と「NEW」のバッジ。**OK soft** (`#e9f6ed` / dark `#173524`, `--cm-ok-soft`) の上で 6.4:1 / 8.7:1。
- **Warn** (`#854d0e` / dark `#f3c969`, `--cm-warn`): 「出さない」のバッジ。**Warn soft** (`#fbf0d5` / dark `#3a2e12`, `--cm-warn-soft`) の上で 6.0:1 / 8.5:1。
- **Error** (`#b42318` / dark `#ff9c91`, `--cm-error`): 失敗の通知。**Error soft** (`#fdeae7` / dark `#43201c`, `--cm-error-soft`) の上で 5.7:1 / 7.1:1。
- 状態色の文字は、対になる soft の地の上にだけ置く。

### Shadows

- **Segment thumb** (`0 1px 2px rgb(13 17 15 / 18%)`, `--cm-shadow-thumb`)
- **Toast** (`0 8px 28px rgb(13 17 15 / 16%)` / dark `0 8px 28px rgb(0 0 0 / 50%)`, `--cm-shadow-toast`)

## 3. Typography Rules

`system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif`。
等幅は variant と `code` だけで、`ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace`（`--cm-mono`）。
日本語の改行は `word-break: auto-phrase` で文節単位にする（未対応のブラウザは通常の改行になる）。

| Role | Font | Size | Weight | Line Height | Notes |
| --- | --- | --- | --- | --- | --- |
| Title | System | 17px | 700 | 1.3 | ページ見出し（`h1`）だけ |
| Heading | System | 14px | 700 | 1.5 | 単位ごとの見出し（1 枚あたり など） |
| Sub-heading | System | 15px | 600 | 1.5 | モデル名、ファイル名 |
| Body | System | 15px | 400 | 1.5 | 既定 |
| Price | System | 15px（内訳は 14px） | 650（内訳は 600） | 1.5 | `tabular-nums` |
| Control | System | 14px | 600 | 1.5 | ボタン、セグメント、絞り込み |
| Input | System | 16px（プレースホルダーは 13px） | 400 | 1.5 | 16px 未満にすると iOS の Safari が入力時に画面を拡大する |
| Notice | System | 14px | 400 | 1.5 | 通知、選択中のファイル名、空の一覧の案内 |
| Caption | System | 13px | 400 | 1.5 | 提供元、補足、内訳を開くボタン。ヘッダーの取得日時だけ 480px 未満で 12px |
| Micro | System / Mono | 12px | 400（バッジは 600） | 1.5 | 件数、バッジ、単位、variant、`code`。これを下限にする |

## 4. Component Stylings

### Header

40px のアプリアイコン、見出しと版のバッジ、価格の取得日時、右端に [マスタを更新] を 1 行に並べる。
480px 未満ではボタンのアイコンを省き、文字を残す。

### Icons

`src/client/Icon.tsx` に集める。24 の viewBox、塗りなし、線幅 1.8、端と角は丸、表示は `18px`（内訳の矢印は `16px`）。
色は文字と同じ（`currentColor`）。意味は隣の文字が伝えるので `aria-hidden` にする。

### Buttons

角丸 `9px`、`min-height: 44px`、`padding: 8px 16px`、アイコンと文字の間は `8px`。

- **Default**: 地 Surface、枠 Line、文字 Ink。
- **Primary**: 地 Primary、文字 On primary。ファイルを選んだ後の [反映する] と、メモの [保存] だけに使う。
- [ファイルを選ぶ] は `label` の中に透明な `input[type=file]` を重ねる。
- Hover: 枠を Control line に、Primary は `opacity: 0.88`（150ms `ease`）。`@media (hover: hover) and (pointer: fine)` の中だけ。
- Active: `opacity: 0.7`。
- Disabled: `opacity: 0.45`、カーソルは `not-allowed`。
- Focus: `outline: 2px solid var(--cm-accent)`、`outline-offset: 2px`（全要素共通の `:focus-visible`）。

### Cards / Containers

- **Panel**: 地 Surface、枠 Line、角丸 `14px`、影なし。モデル一覧とマスタの更新に使う。
  `overflow: hidden` は中の固定表示を効かなくするので、`overflow: clip` で角を切る。
- **Detail**: 開いたときだけ出す単価の内訳。地 Subtle、角丸 `9px`、`padding: 12px 14px`。
- **Badge**: 角丸 `999px`、`padding: 1px 9px`。版と「マスタ外」は地 Subtle・文字 Muted、「出さない」は地 Warn soft・文字 Warn、「NEW」は地 OK soft・文字 OK（`12px` の `sparkle` アイコンを添える）。

### Inputs / Forms

- **Switch**（`input[type=checkbox][role=switch]`）: `40 × 24px`、つまみ `18px`。オンは Switch on、オフは Switch off。
  `label` は `44px` 以上で、つまみの外側も押せるようにする。更新中は `cursor: progress`、`label` ごと `opacity: 0.5`。
  見出しの右端に「一覧に出す」と書き、何のスイッチかを示す（読み上げはスイッチごとの `aria-label` が担う）。
- **Segmented control**（`role=radiogroup` + ネイティブの radio）: 溝 Subtle（角丸 `9px`、内側 `3px`）、
  選択中は Thumb のつまみ（角丸 `7px`、Segment thumb の影）と Ink の文字、それ以外は Muted。
  見た目の高さは項目 `38px`、押せる範囲は溝を含めた `44px`。一覧の種類と並び順に使う。
- **種類のセグメント**: 各項目にアイコンと件数（Micro、`tabular-nums`）を置く。色は文字と同じ。件数は行ではなくモデルの数。
- **Search**: `min-height: 44px`、角丸 `9px`、地 Surface、枠 Control line、左にアイコン。残りの幅いっぱいに伸ばす。
- **Filter**（`aria-pressed`）: 「出さない」と件数（表示中の種類と「価格マスタに無いモデル」の合計）。Default のボタンと同じ形で、押すと Primary の配色になる。
- **Note editor**: 行の [メモ] で、その行の下に入力欄（`textarea`。Search と同じ枠で、行数に合わせて伸ばす）と [保存]（Primary）[やめる]（Default）を開く。
  Enter で保存、Shift+Enter で改行、Escape で閉じ、保存中は [メモ] も押せなくする。閉じたらフォーカスを [メモ] へ戻す。失敗は入力欄の下の Notice に出し、入力は残す。
- **Master row**: `padding: 16px`（720px 以上は左右 `20px`）。`prices.json` と Markdown の書き出しを 1 行ずつ置く。`prices.json` は名前と用途の右に
  [ダウンロード] [ファイルを選ぶ] を置く。選んだ後は、その下の Subtle の帯にファイル名と [反映する] を出し、結果はさらに下の Notice で伝える。
- **Notice**: soft の地、角丸 `9px`、`padding: 10px 14px`、左にアイコン（成功はチェック、失敗は感嘆符）。
  失敗は `role="alert"`、それ以外は `role="status"`。アラートダイアログは使わない。
- **Toast**: スイッチの失敗の Notice は画面の下端から `16px` に固定し、Toast の影を付ける（一覧の途中で操作しても見える）。
- **Skeleton**: 一覧を待つ間は、同じ Panel の中に Subtle の仮の行を 8 本出す。読み上げ用に「読み込み中…」を隠して置く。

### App icon

緑の値札（`#4ade80`）と `$` を濃い地（`#17201b`）に置く。ライト / ダーク共通で、地に対して 9.6:1。
元の図形は `src/client/assets/icon.svg` で、変えたら PNG と ICO も書き出し直す。

- `icon-192` / `icon-512`: 角丸つき。`icon-192` は画面のヘッダーにも使う。`apple-touch-icon`（180px）は OS が角を切るため全面を塗る
- `icon-maskable-512`: 全面を塗り、値札を 0.85 倍にして中央の安全領域（直径 80%）に収める
- favicon の 32 / 48px は値札を 1.15 倍にする。16px は `$` が潰れるので外し、穴を大きくする
- `theme-color` は Background のライト / ダークに合わせる。manifest は 1 色しか持てないためライトの値にする

### Navigation

ページ遷移は無い。種類のセグメント・並び順のセグメント・検索・「出さない」の絞り込みを Toolbar にまとめ、
一覧の Panel の上端に `position: sticky; top: 0` で固定する。地は Surface、下に Line を引く。
720px 以上では単位の見出しも Toolbar の下（`top: 68px`）に固定する。
固定した部分の裏にフォーカスが隠れないよう、`:root` に `scroll-padding-block` を持たせる。Toolbar の高さを変えたら合わせる。

種類は「画像 / 音声」の 2 択で、既定は画像。両方を混ぜた一覧は、単価を比べられないので持たない。
並び順は「安い順 / 名前順」で、既定は安い順。状態は画面だけで持ち、URL には出さない。

「マスタの更新」はヘッダーのボタンで開閉する。マスタを読めないときは復旧の手段になるので、最初から開いておく。
反映中に閉じても行の状態は保ち、結果が出たら開いて通知を見せる。

### Sections

安い順は単位ごとに節を分け、`1 枚あたり → 1 メガピクセルあたり → 100 万文字あたり → 100 万バイトあたり →
100 万トークンあたり → 1 分あたり → 1 回あたり` の順に置く。見出しの横に、比べるときの注意を Caption で添える。
名前順は 1 つの節にまとめ、行の単価に単位を付ける。

### Model row

880px 以上は `grid-template-columns: minmax(0, 1fr) 350px auto auto` の 1 段で、左からモデル名、提供元と内訳のボタン、単価、スイッチ。
それより狭いときは 2 段にし、1 段目にモデル名、2 段目に提供元・内訳のボタンと単価を置く。スイッチは右端で段をまたぐ。
単価は整数部を右揃え、小数部を左揃えにして、小数点の位置を行の間で揃える。
列の幅は整数部 `$120`、小数部 `.01125` までが収まる値にする（はみ出すとその行だけ列がずれる）。

- 単価は最安の設定。基本か解像度の行があるうちは、加算オプション（`style_references` など）を最安に選ばない
- 出力の単価があれば出力を使い、入力の単価は「入力 $0.5」として手前に添える（出力と単位が違うときは単位も付ける）。
  トークン単価で入力しか無いモデルは「入力のみ」と書き、出力で並ぶモデルの後ろに置く
- 価格が 2 つ以上あるモデルは「12 種類 〜$0.21」のボタンで内訳を開く。内訳は品質（low / medium / high）ごとに
  1 行にし、解像度の小さい順に並べる
- 名前の後ろに [メモ] を Caption / Muted の文字ボタンで置く。書いたメモは名前の下に Caption で出す
- 一覧に出さないモデルは「出さない」のバッジを添え、名前と単価の色を Muted に落とす（`opacity` は使わない）
- 直前の `prices.json.bak` に無かったモデルには「NEW」のバッジを添える（`.bak` が無い・読めないときは出さない）
- 「出さない」絞り込み時は、現在の `prices.json` に無く `enabled.json` にのみ残るモデルを末尾の「価格マスタに無いモデル」節にまとめる（画像 / 音声の区別が無いため種類タブ共通）。単価は出さず、「出さない」「マスタ外」のバッジと [メモ]・スイッチを置く
- 幅が足りないときは、内訳のボタンを提供元の下へ折り返す

## 5. Layout Principles

- 基本単位は 4px。使う値は `2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 20 / 24 / 40`
- 内容の最大幅 `960px`（余白込みで `1008px`）。左右の余白は `16px`、720px 以上は `24px`
- 面の間は `16px`、720px 以上は `20px`。行の高さは `48px` 以上
- 角丸: Panel `14px` / ボタン・入力・溝・内訳・通知 `9px` / セグメントのつまみ `7px` / バッジ `999px`
- 面は 1px の枠線で、面の中は余白と 1px の区切り線で分ける

## 6. Depth & Elevation

| Level | 用途 | 値 |
| --- | --- | --- |
| 0 | Background、Panel、内訳、固定ツールバー | 影なし。枠線と面の色の差だけで重ねる |
| 1 | セグメントのつまみ | `--cm-shadow-thumb` |
| 2 | スイッチの失敗の Toast | `--cm-shadow-toast` |

動き（すべて `prefers-reduced-motion: no-preference` の中にだけ書く）:

| 対象 | 時間 | イージング | 理由 |
| --- | --- | --- | --- |
| セグメントのつまみ | 200ms | `cubic-bezier(0.645, 0.045, 0.355, 1)`（ease-in-out-cubic） | 画面上で動く要素。キーボード操作中（`:focus-visible`）は動かさない |
| スイッチのつまみ / 溝の色 | 200ms | ease-in-out-cubic / `ease` | 同上 / 色の変化 |
| 通知の出現 | 200ms | `cubic-bezier(0.215, 0.61, 0.355, 1)`（ease-out-cubic） | 入ってくる要素。`translateY(4px)` と透明度から |
| 内訳の矢印 | 150ms | ease-out-cubic | 開閉の手応え |
| ボタンの hover / 押下 | 150ms | `ease` | 枠の色と透明度の変化 |
| 読み込み中の仮の行 | 1.4s の繰り返し | `ease-in-out` | 待っていることを示す。透明度だけを変える |

動かすのは `transform` と `opacity`（色は `background-color` と `border-color`）だけにする。

## 7. Do's and Don'ts

### Do

- 新しい色は役割を決めてから `--cm-` 変数に足し、ライトとダークの両方でコントラストを計算する
- 状態は文言と形（スイッチの位置、アイコン）で伝え、色は補助にする
- 数値には `tabular-nums` を付ける
- 操作できる要素には `:focus-visible` のリングが出ることを確かめる
- 動きは `prefers-reduced-motion: no-preference` の中に足す
- 選択肢が 2–3 個の切り替えはセグメントで出す（`select` にしない）
- 単価を並べるときは単位を揃え、違う単位は節を分ける
- 失敗は画面の中の通知で伝え、何が起きてどうすればよいかを書く

### Don't

- 面に影や blur を付けない（影はセグメントのつまみと Toast だけ）
- 緑・黄・赤を状態とフォーカス以外（装飾、見出し、カテゴリ分け）に使わない。アプリアイコンだけは例外
- `scale(0)` から出したり、300ms を超える動きを付けたりしない（読み込み中の点滅は例外）
- タッチ端末で hover を発火させない
- 12px より小さい文字、Muted より薄い文字を使わない。文字を含む要素に `opacity` を掛けて弱めない（操作できない無効状態と、押している間だけは例外）
- モデルごとに別のカードへ分けない（一覧は 1 枚の Panel にまとめる）
- 全行に同じ状態の文言を繰り返さない（少数派だけに添える）
- アイコンだけのボタンを作らない
- `alert()` / `confirm()` で結果を伝えない

## 8. Responsive Behavior

| 幅 | 変化 |
| --- | --- |
| 880px 以上 | モデル名・提供元・内訳のボタン・単価・スイッチが 1 段に並ぶ |
| 720px 以上 | Toolbar が 1 段になり、単位の見出しも固定する。余白を広げる |
| 720px 未満 | Toolbar は 2 段。単価の単位は数字の下に置く。[ダウンロード] [ファイルを選ぶ] は幅いっぱいに並べる。メモの入力欄は 1 段使い、ボタンはその下に置く |
| 480px 未満 | ヘッダーのボタンはアイコンを省く |

- 320px でも横にはみ出さないようにする
- 操作できるものはマウスでも 44px 以上にする。内訳と [メモ] のボタンだけ 32px で、タッチ端末（`pointer: coarse`）では 44px にする

## 9. Agent Prompt Guide

### 主な色

| 役割 | Light | Dark |
| --- | --- | --- |
| 地 / 面 | `#f7f8f7` / `#ffffff` | `#0d110f` / `#161c18` |
| 文字 / 補足 | `#17201b` / `#58635c` | `#edf2ee` / `#a3afa7` |
| 主ボタン | `#17201b` | `#edf2ee` |
| 一覧に出す（スイッチの緑） | `#15803d` | `#2c9a57` |
| 出さない（黄） | `#854d0e`（地は `#fbf0d5`） | `#f3c969`（地は `#3a2e12`） |
| 失敗（赤） | `#b42318`（地は `#fdeae7`） | `#ff9c91`（地は `#43201c`） |

### 指示の例

- 「マスタの更新に『差分を確認』の行を足して。Master row の形で、ボタンは Default、結果は行の下の Notice に出す」
- 「モデル行に最終更新日を出して。提供元と同じ Caption / Muted で、提供元の後ろに置く」
- 「一覧を『メモがあるものだけ』に絞れるようにして。Toolbar に『出さない』と同じ Filter を足す」
- 「新しい状態色が要るなら、まず DESIGN.md の Color Palette に役割と両モードのコントラストを書いてから CSS に足す」

### 繰り返すとき

変更後はライト / ダーク / 幅 390px の 3 つでスクリーンショットを撮り、この文書の Do's and Don'ts と突き合わせる。
値を変えたら styles.css と DESIGN.md の両方を直す。

# Design System of Cost Master

cost-master の画面（`/`）の見た目の正。値は [src/client/styles.css](src/client/styles.css) の `--cm-` 変数と
一致させ、片方を変えたらもう片方も同じ PR で直す。

## 1. Visual Theme & Atmosphere

Apple の Human Interface Guidelines にある「グループ化したリスト」を土台にした、静かな管理画面。
見る人は 1 人で、月に数回、価格の確認と「一覧に出す / 出さない」の切り替えのために開く。
装飾を足さずに、安いモデルから順に、モデル名と単価を素早く拾えることを優先する。

- 背景は薄いグレー（`#f2f2f7`）、内容は白い角丸の面（`12px`）に載せ、影は付けない
- 1 モデルは 1 行。単価の単位ごとに見出しと面を分け、行の間は左を `16px` 空けた 0.5px の区切り線で分ける
- 文字はシステムフォントだけを使い、大きさと太さで階層を作る（色で作らない）
- 強調色は 1 色 1 役割: 青 = 操作できるもの、緑 = 一覧に出す、オレンジ = 一覧に出さない / 失敗
- 状態は色だけで伝えない（スイッチの位置で示し、少数派の「出さない」だけ文言を添える。全行に「出す」を並べると見分けにくい）
- 種類（画像 / 音声）は文字で示す。カテゴリ分けに状態色（緑 / オレンジ）は使わない
- 数値は `tabular-nums` で桁を揃え、行の単価は小数点の位置も揃える
- すりガラス（blur）は固定表示のツールバーだけに使い、内容の面には使わない
- 動きは 200ms 以下で、状態の変化を追えるところにだけ付ける。`prefers-reduced-motion` では止める
- ライトとダークは別々に値を選び、どちらも文字のコントラスト 4.5:1 以上を確認する

## 2. Color Palette & Roles

コントラストは表の背景色に対する値（WCAG 2 の相対輝度で計算）。

### Surface & borders

- **Background** (`#f2f2f7` / dark `#000000`, `--cm-bg`): ページの地。
- **Surface** (`#ffffff` / dark `#1c1c1e`, `--cm-surface`): モデル一覧、マスタの更新、検索欄、ヘッダーのボタンの面。
- **Fill** (`rgba(118,118,128,0.08)` / dark `0.18`, `--cm-fill`): 面の中の単価の内訳。
- **Fill strong** (`rgba(118,118,128,0.12)` / dark `0.24`, `--cm-fill-strong`): セグメントの溝、「出さない」の絞り込み、ファイル選択ボタン。上の文字は Ink にする（ライトの Muted は 4.0:1 で足りない）。
- **Separator** (`rgba(60,60,67,0.16)` / dark `rgba(84,84,88,0.65)`, `--cm-line`): 行の区切り線。
- **Material** (`rgba(242,242,247,0.8)` / dark `rgba(0,0,0,0.72)`, `--cm-material`): 固定ツールバーの地。`saturate(180%) blur(20px)` と組み合わせる。

### Text hierarchy

- **Ink** (`#1d1d1f` / dark `#f5f5f7`, `--cm-ink`): 本文、モデル名、単価。Surface に対して 16.8:1 / 15.6:1。
- **Muted** (`#6e6e73` / dark `#98989d`, `--cm-muted`): 提供元、補足、検索欄のプレースホルダー、一覧に出さない行の名前と単価。Surface に対して 5.1:1 / 5.9:1、Background に対して 4.5:1 / 7.3:1、単価の内訳に対して 4.6:1 / 4.8:1。
- 文字に `opacity` を掛けて薄くしない（上の値が保てなくなる。無効状態のボタンとスイッチだけは例外）。弱めるときは Ink → Muted に色を替える。

### Interactive

- **Accent** (`#0066cc` / dark `#2997ff`, `--cm-accent`): リンク色の文字、内訳を開くボタン、フォーカスリング。Surface に対して 5.6:1 / 5.6:1。
- **Accent fill** (`#0071e3`, `--cm-accent-fill`): 主ボタンの地。白文字で 4.7:1。ライト / ダーク共通。
- **Accent tint** (`rgba(0,113,227,0.1)` / dark `rgba(41,151,255,0.16)`, `--cm-accent-tint`): 副ボタンの地。

### Status

- **Positive** (`#1e7e34` / dark `#30d158`, `--cm-positive`): オンのスイッチ、成功の通知。Surface に対して 5.1:1 / 8.4:1。
- **Warn** (`#c93400` / dark `#ff9f0a`, `--cm-warn`): 「出さない」の文言、失敗の通知。Surface に対して 5.3:1 / 8.3:1。
- **Switch off** (`#8e8e93` / dark `#78787d`, `--cm-switch-off`): オフのスイッチの溝。Surface に対して 3.3:1 / 3.9:1（非テキストの 3:1 を満たす）。
- **Thumb** (`#ffffff` / dark `#636366`, `--cm-thumb`): セグメントの選択中のつまみ。ライトは Surface と同じ白、ダークは溝より明るいグレーにして選択位置を見せる。上の Ink は 16.8:1 / 5.5:1。
- 状態色の文字は Surface か Fill の上にだけ置く。色付きの地（tint）に重ねると 4.5:1 を割るため、通知は Surface の地に左 3px の帯で区別する。

### Shadows

- **Segment thumb** (`0 1px 3px rgba(0,0,0,0.12), 0 0 0 0.5px rgba(0,0,0,0.04)`, `--cm-shadow-thumb`)
- **Switch knob** (`0 2px 4px rgba(0,0,0,0.18), 0 0 0 0.5px rgba(0,0,0,0.04)`, `--cm-shadow-knob`)

## 3. Typography Rules

`-apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif`。
等幅は variant と `code` だけで、`ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace`（`--cm-mono`）。
日本語の改行は `word-break: auto-phrase` で文節単位にする（未対応のブラウザは通常の改行になる）。

| Role | Font | Size | Weight | Line Height | Letter Spacing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Display | System | 28px | 700 | 1.2 | -0.01em | ページ見出し（`h1`）だけ |
| Heading | System | 17px | 600 | 1.5 | 0 | 単位ごとの見出し（1 枚あたり など） |
| Sub-heading | System | 15px | 600 | 1.5 | 0 | モデル名 |
| Body | System | 15px | 400 | 1.5 | 0 | 既定 |
| Price | System | 16px（内訳は 14px） | 600 | 1.5 | 0 | `tabular-nums` |
| Control | System | 14px | 400（選択中は 600） | 1.5 | 0 | セグメント、検索欄、「出さない」 |
| Button | System | 13px | 600 | 1.5 | 0 | 主 / 副 / 中立ボタン |
| Caption | System | 13px | 400 | 1.5 | 0 | 提供元、補足、状態の文言、内訳を開くボタン、通知 |
| Micro | System / Mono | 12px | 400 | 1.5 | 0 | 件数、名前順のときの単位、variant。11px を下限にする |

## 4. Component Stylings

### Buttons

カプセル形（`border-radius: 999px`）、`min-height: 44px`、`padding: 6px 18px`。

- **Primary**: 地 `--cm-accent-fill`、文字 `#ffffff`。ファイルを選んだ後の [反映する] だけに使う。
- **Secondary**: 地 `--cm-accent-tint`、文字 `--cm-accent`。ダウンロードのように副次的な操作。
  ページの地に置くヘッダーのボタンは、tint では 4.4:1 になるため地を Surface にする。
- **Neutral**: [ファイルを選ぶ]。地 `--cm-fill-strong`、文字 `--cm-ink`。`label` の中に透明な `input[type=file]` を重ねる。
- Hover: 地を少し暗くする（150ms `ease`）。`@media (hover: hover) and (pointer: fine)` の中だけ。
- Active: `transform: scale(0.97)`（150ms ease-out）。
- Disabled: `opacity: 0.4`、カーソルは既定。
- Focus: `outline: 2px solid var(--cm-accent)`、`outline-offset: 2px`（全要素共通の `:focus-visible`）。

### Cards / Containers

- **Group**: 地 Surface、角丸 `12px`、枠線と影なし、`overflow: hidden`。モデル一覧とフォームに使う。
- **Detail**: 開いたときだけ出す単価の内訳。地 Fill、角丸 `8px`、`padding: 10px 12px`。

### Inputs / Forms

- **Switch**（`input[type=checkbox][role=switch]`）: `44 × 26px`、つまみ `22px`。オンは Positive、オフは Switch off。
  `label` は高さ `48px` で、つまみの外側も押せるようにする。更新中は `cursor: progress`、`label` ごと `opacity: 0.5`。
- **Segmented control**（`role=radiogroup` + ネイティブの radio）: 溝 Fill strong（角丸 `9px`、内側 `2px`）、
  選択中は Thumb のつまみ（ライトは白、ダークは `#636366`。角丸 `7px`、Segment thumb の影）と太字。
  各項目は `min-height: 40px`。一覧の種類と並び順に使う。
- **種類のセグメント**: 各項目に件数（Micro、`tabular-nums`）を置く。色は文字と同じ。件数は行ではなくモデルの数。
- **Search**: `min-height: 44px`、角丸 `9px`、地 Surface。残りの幅いっぱいに伸ばす。
- **Filter**（`aria-pressed`）: 「出さない」と件数。溝と同じ地で、押すと地 Ink・文字 Background に反転する。
- **Master row**: `padding: 14px 16px`。ファイルごとに 1 行にし、名前と用途の右に [ダウンロード] [ファイルを選ぶ]、
  選んだ後に [反映する] を足す。結果はその行の下に Positive / Warn の文字で出す。
- **Notice**: 地 Surface、角丸 `8px`、`padding: 10px 14px`。文字は Muted / Positive / Warn、成功と失敗は左に文字色の 3px の帯（`inset 3px 0 0 currentColor`）。失敗は `role="alert"`、
  それ以外は `role="status"`。アラートダイアログは使わない。

### App icon

白い値札と `$` を Accent fill（`#0071e3`）の地に置く。元の図形は `src/client/assets/icon.svg` で、変えたら PNG と ICO も書き出し直す。

- `icon-192` / `icon-512`: 角丸つき。`apple-touch-icon`（180px）は OS が角を切るため全面を塗る
- `icon-maskable-512`: 全面を塗り、値札を 0.85 倍にして中央の安全領域（直径 80%）に収める
- favicon の 32 / 48px は値札を 1.15 倍にする。16px は `$` が潰れるので外し、穴を大きくする
- `theme-color` は Background のライト / ダークに合わせる。manifest は 1 色しか持てないためライトの値にする

### Navigation

ページ遷移は無い。種類のセグメント・並び順のセグメント・検索・「出さない」の絞り込みを Toolbar にまとめ、
`position: sticky; top: 0` で固定する。地は Material、左右はページの余白まで広げる（`margin: 0 -20px; padding: 10px 20px`）。
スイッチの失敗の通知も Toolbar の中に出す（一覧の途中で操作しても見える）。

種類は「画像 / 音声」の 2 択で、既定は画像。両方を混ぜた一覧は、単価を比べられないので持たない。
並び順は「安い順 / 名前順」で、既定は安い順。状態は画面だけで持ち、URL には出さない。

「マスタの更新」はヘッダーのボタンで開閉する。マスタを読めないときは復旧の手段になるので、最初から開いておく。
反映中に閉じても行の状態は保ち、結果が出たら開いて通知を見せる。

### Sections

安い順は単位ごとに節を分け、`1 枚あたり → 1 メガピクセルあたり → 100 万文字あたり → 100 万バイトあたり →
100 万トークンあたり → 1 分あたり → 1 回あたり` の順に置く。見出しの横に、比べるときの注意を Caption で添える。
名前順は 1 つの節にまとめ、行の単価に単位を付ける。

### Model row

`grid-template-columns: minmax(0, 1fr) auto auto`。左からモデル名（Sub-heading）と提供元（Caption）、単価、スイッチ。
単価は整数部を右揃え、小数部を左揃えにして、小数点の位置を行の間で揃える。

- 単価は最安の設定。基本か解像度の行があるうちは、加算オプション（`style_references` など）を最安に選ばない
- 出力の単価があれば出力を使い、入力の単価は「入力 $0.5」として手前に添える（出力と単位が違うときは単位も付ける）。
  トークン単価で入力しか無いモデルは「入力のみ」と書き、出力で並ぶモデルの後ろに置く
- 価格が 2 つ以上あるモデルは「12 種類 〜$0.21」のボタンで内訳を開く。内訳は品質（low / medium / high）ごとに
  1 行にし、解像度の小さい順に並べる
- 一覧に出さないモデルは「出さない」を添え、名前と単価の色を Muted に落とす（`opacity` は使わない）
- 幅が足りないときは、提供元・内訳のボタンの順に名前の下へ折り返す

## 5. Layout Principles

- 基本単位は 4px。使う値は `2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 20 / 24 / 32 / 40 / 64`
- 最大幅 `960px`、左右の余白 `20px`、上 `32px`、下 `64px`
- 節の間は `16px`、見出しと面の間は `8px`、行の高さは `48px` 以上
- 角丸: Group `12px` / セグメントの溝 `9px` / つまみ `7px` / 内訳・通知 `8px` / ボタン `999px`
- 余白で区切り、枠線は区切り線（0.5px）だけにする

## 6. Depth & Elevation

| Level | 用途 | 値 |
| --- | --- | --- |
| 0 | Background、Group、内訳 | 影なし。面の色の差だけで重ねる |
| 1 | セグメントのつまみ | `0 1px 3px rgba(0,0,0,0.12), 0 0 0 0.5px rgba(0,0,0,0.04)` |
| 1 | スイッチのつまみ | `0 2px 4px rgba(0,0,0,0.18), 0 0 0 0.5px rgba(0,0,0,0.04)` |
| 2 | 固定ツールバー | 影なし。Material + `backdrop-filter: saturate(180%) blur(20px)`（`-webkit-` 付きも書く） |

動き（すべて `prefers-reduced-motion: reduce` で `transition: none` / `animation: none`）:

| 対象 | 時間 | イージング | 理由 |
| --- | --- | --- | --- |
| セグメントのつまみ | 200ms | `cubic-bezier(0.645, 0.045, 0.355, 1)`（ease-in-out-cubic） | 画面上で動く要素。キーボード操作中（`:focus-visible`）は動かさない |
| スイッチのつまみ / 溝の色 | 200ms | ease-in-out-cubic / `ease` | 同上 / 色の変化 |
| 通知の出現 | 200ms | `cubic-bezier(0.215, 0.61, 0.355, 1)`（ease-out-cubic） | 入ってくる要素。`translateY(-4px)` と透明度から |
| ボタンの押下 | 150ms | ease-out-cubic | 押したことの即時の手応え |
| ボタンの hover | 150ms | `ease` | 色の変化 |

動かすのは `transform` と `opacity`（色は `background-color`）だけにする。

## 7. Do's and Don'ts

### Do

- 新しい色は役割を決めてから `--cm-` 変数に足し、ライトとダークの両方でコントラストを計算する
- 状態は文言と形（スイッチの位置）で伝え、色は補助にする
- 数値には `tabular-nums` を付ける
- 操作できる要素には `:focus-visible` のリングが出ることを確かめる
- 動きを足したら `prefers-reduced-motion` の指定を同じ変更で足す
- 選択肢が 2–3 個の切り替えはセグメントで出す（`select` にしない）
- 単価を並べるときは単位を揃え、違う単位は節を分ける
- 失敗は画面の中の通知で伝え、何が起きてどうすればよいかを書く

### Don't

- 内容の面に影や blur を付けない（blur は固定ツールバーだけ）
- 緑とオレンジを状態以外（装飾、見出し、カテゴリ分け）に使わない
- `scale(0)` から出したり、300ms を超える動きを付けたりしない
- 1 日に何度も触る hover に動きを付けない。タッチ端末で hover を発火させない
- 11px より小さい文字、Muted より薄い文字を使わない。文字を含む要素に `opacity` を掛けて弱めない（操作できない無効状態だけは例外）
- モデルごとに別のカードへ分けない（同じ単位は 1 枚の Group にまとめる）
- 全行に同じ状態の文言を繰り返さない（少数派だけに添える）
- `alert()` / `confirm()` で結果を伝えない

## 8. Responsive Behavior

| 幅 | 変化 |
| --- | --- |
| 広いとき | モデル名・提供元・内訳のボタン・単価・スイッチが 1 行に並ぶ |
| 狭いとき | 提供元と内訳のボタンが名前の下へ折り返す。Toolbar は 2 段になる |

折り返しは flex の幅で決まり、ブレークポイントは持たない。

- 操作できるものはマウスでも 44px 前後にする。内訳のボタンだけ 36px で、タッチ端末（`pointer: coarse`）では 44px にする
- 文字の大きさは幅で変えない

## 9. Agent Prompt Guide

### 主な色

| 役割 | Light | Dark |
| --- | --- | --- |
| 地 / 面 | `#f2f2f7` / `#ffffff` | `#000000` / `#1c1c1e` |
| 文字 / 補足 | `#1d1d1f` / `#6e6e73` | `#f5f5f7` / `#98989d` |
| 操作（青） | `#0066cc`（地は `#0071e3`） | `#2997ff`（地は `#0071e3`） |
| 一覧に出す（緑） | `#1e7e34` | `#30d158` |
| 一覧に出さない / 失敗（オレンジ） | `#c93400` | `#ff9f0a` |

### 指示の例

- 「マスタの更新に『差分を確認』の行を足して。Master row の形で、ボタンは Secondary、結果は行の下に出す」
- 「モデル行に最終更新日を出して。提供元と同じ Caption / Muted で、提供元の後ろに置く」
- 「一覧を『メモがあるものだけ』に絞れるようにして。Toolbar に『出さない』と同じ Filter を足す」
- 「新しい状態色が要るなら、まず DESIGN.md の Color Palette に役割と両モードのコントラストを書いてから CSS に足す」

### 繰り返すとき

変更後はライト / ダーク / 幅 390px の 3 つでスクリーンショットを撮り、この文書の Do's and Don'ts と突き合わせる。
値を変えたら styles.css と DESIGN.md の両方を直す。

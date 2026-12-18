# チャット本文の Markdown 描画

assistant の本文 (`MessageView`) に含まれる Markdown を、外部ライブラリを足さずに描画する。解析は `client/src/lib/markdown/` の純関数、描画は `client/src/components/markdown/` の React 要素が持つ。ファイルプレビューの `.md` も同じ `MarkdownView` を使い、画像の解決基準だけを差し替える（[file-preview.md](file-preview.md#markdown-プレビュー)）。設定 → スキルの本文プレビューは、同じ本文をソース表示と切り替えて読むために使う（[ui-layout.md](ui-layout.md#設定の一覧と編集の境界)）。見た目とテーマ / CSP の前提は [frontend.md](frontend.md)、検証コマンドは [../AGENTS.md](../AGENTS.md) を参照する。

## 原則

1. **サブセット実装**: CommonMark の完全互換は狙わない。対応する記法をこの文書で明示し、それ以外は原文表示に落とす。
2. **落ちない**: 解析は例外を投げない。解釈できない記法はその部分だけ元のテキストに戻し、メッセージ全体は描画し続ける。
3. **DOM 文字列を作らない**: `innerHTML` / `dangerouslySetInnerHTML` / `DOMParser` を使わない。本文由来の文字列が HTML として解釈される経路そのものを持たない（`client/test/markdownSafety.test.ts` がソース走査で固定する）。
4. **解析は DOM / React 非依存**: `lib/markdown/` は相対 import だけの純関数にして、Node のテストで検証できるようにする。
5. **外部ライブラリを足さない**: クライアントは React + Tailwind のみ。KaTeX や Mermaid.js はインライン `style` 属性を出力し、本番の CSP（`style-src 'self'`）で崩れるため採用しない。

## パイプライン

```
MessageView (assistant の本文) / FilePreview (ファイルの Markdown プレビュー) / SkillDetailPanel (設定 → スキルの本文プレビュー)
  └─ MarkdownView          text → MdBlock[]        lib/markdown/parse.ts
        ├─ コードフェンス → MdToken[]              lib/markdown/highlight.ts
        ├─ 図フェンス → SvgModel                   lib/markdown/diagram.ts
        ├─ 数式 ($$ / \[) → MathNode               lib/markdown/latex.ts
        │     └─ レイアウト (CSS クラス + 派生値)   lib/markdown/latexLayout.ts
        ├─ 表 / リスト / 引用 → 再帰的に parse + 描画
        └─ 段落・見出し → MdInline[]               lib/markdown/inline.ts
              └─ 強調 / コードスパン / リンク / 生 HTML / 自動リンク / インライン数式
                    ├─ コードスパン → 参照のときだけ button  components/markdown/FileRefLink.tsx
                    └─ HtmlNode / MathNode         lib/markdown/{html,latex}.ts
  └─ components/markdown/{MarkdownView,CodeBlock,HtmlInline,MathView,Diagram,FileRefLink,MarkdownImageRefs}.tsx
        └─ 画像のクリック拡大 → components/ImageZoom.tsx (添付の履歴とも共有)
```

`parse.ts` は 1 段だけブロックに分ける。リスト項目・引用の中身は `source` 文字列として保持し、描画側が `MarkdownBlocks` を再帰的に呼ぶ。この形にすると、props が文字列だけで済むためブロック単位の `memo` が効き、ストリーミング中は伸びているブロックだけを解析し直す。

## 対応サブセット（契約）

| 記法 | 対応 | 備考 |
| --- | --- | --- |
| 見出し `#`〜`######` / 段落 / 段落内改行 | ✓ | 段落内の改行は `<br>` にする（従来の `whitespace-pre-wrap` と同じ見え方） |
| 強調 `**b**` `*i*` `~~s~~` / コードスパン | ✓ | `_` は語中では強調しない（`snake_case` を壊さない）。コードスパンはファイル参照として操作要素になり得る（下記） |
| リンク `[t](url "title")` / 自動リンク（[裸の URL](#裸の-url自動リンク)） / 画像 | ✓ | 画像は同一オリジン（相対パス）のみ。相対パスは、チャット本文では作業フォルダ相対、ファイルプレビューでは表示中のファイルのディレクトリ相対で解決して raw URL へ写す（下記）。クリックで拡大表示する（リンクの中は対象外。[画像の拡大表示](#画像の拡大表示)） |
| 箇条書き / 番号付き / 入れ子 / タスクリスト `- [ ]` | ✓ | 番号付きは開始番号を保つ |
| 引用 `>` / 水平線 | ✓ | |
| 表（パイプテーブル、`:---:` の整列） | ✓ | 折り返して読み幅に収める。収まらない表は横スクロール。区切り行の列数がヘッダと違うときは表にしない |
| コードフェンス | ✓ | ts / tsx / js / json / bash / python / css / html / c / cpp / java / go / rust / diff / md。未知の言語はハイライトなし。本文の左に行番号を出す（[コードブロックの行番号](#コードブロックの行番号)） |
| 生 HTML | △ | 下記の許可リストのみ |
| 実体参照 `&amp;` `&#65;` | △ | 生 HTML の中のテキストだけ標準 5 種（`&amp;` `&lt;` `&gt;` `&quot;` `&apos;`）と数値参照を戻す。markdown 本文（生 HTML の外）はそのまま表示する |
| 数式 `$…$` `\(…\)` `$$…$$` `\[…\]` | ✓ | 前後に空白が無い `$` だけでインライン数式にする。対応コマンドは下記 |
| 図 ` ```mermaid ` | ✓ | `flowchart TD` / `TB` / `LR` と `sequenceDiagram`。フェンスが閉じてからのみ描画する（下記） |
| HTML ブロック / 脚注 / 定義リスト / 表のセル内改行 / 遅延継続行 | ✗ | 原文表示 |

## 裸の URL（自動リンク）

本文の `http://…` / `https://…` は山括弧なしでもリンクにする。境界と終端だけを決め、記法は増やさない（`readBareUrl`）。

- **直前の文字** — ASCII の英数字と `_` の直後だけリンクにしない（`xhttps://example.com` を語中の綴りとみなす）。空白・記号・日本語の直後（`参考：気象庁（東京）https://…` / `詳しくはhttps://…`）はリンクにする。日本語の文字を語の続きに含めないのは、語を区切らずに URL を書く日本語の本文に合わせるため（GitHub と同じ扱い）
- **終端** — 空白と `<` `>` `"`、日本語の閉じ括弧（`）` `］` `｝` `＞` `」` `』` `】` `》` `〉` `〕` `〗` `〙` `〛` `｣`）と句読点（`。` `、` `！` `？`）で URL の字面を終える（括弧と句読点は本文に残る）。末尾の ASCII 記号（`.` `,` `;` `:` `!` `?`）もリンクに含めない。閉じ `)` は開き `(` の数が足りているときだけ残し、ASCII の `]` `}` は URL に含まれうるため終端にしない

## シンタックスハイライト

フェンスの言語ごとに、字面を順序つきの規則でトークンに分ける（`client/src/lib/markdown/highlight.ts`。外部ライブラリは足さない）。同じ `'` でも言語によって意味が違うため、規則は「コメント / 引用符（二重引用符とバックティック）/ 数値 / 単一引用符 / 演算子」の組にして、**数値と単一引用符だけを言語ごとに差し替える**。

- JS / TS / Java / Go の `'…'` は文字列（長さを制限しない。`'ab'` も 1 つの文字列）
- C / C++ の `'…'` は文字定数で、同じく長さを制限しない（`'a'` / `'\x41'` / `'\101'` / `'ab'`）。数値は桁区切り（`1'000'000`）を 1 つの数値として飲み、区切りの `'` を文字定数の開始と間違えない
- Rust の `'…'` は 1 文字のリテラルだけ（`'a'` / `'\n'` / `'\x41'` / `'\u{41}'` / 絵文字）。それ以外の `'a` はライフタイムとして地の文のまま残す
- 未知の言語と [上限](#解析の上限ストリーミング対策)を超える本文はハイライトしない。色が付かないだけで本文は変えない

## コードブロックの行番号

コードフェンス（`CodeBlock`）は本文の左に行番号の列を出す。番号は表示だけのもので、本文の文字列（コピー・選択・ハイライト）には含めない。番号の文字列と行数は `client/src/lib/codeLines.ts` の純関数が返す（ファイルプレビューと同じ実装。`client/test/markdownCodeBlock.test.ts` が固定する）。

- 番号の列は 1 から行数までを改行で繋いだ**1 つのテキストノード**にする（`.md-code-gutter`）。行ごとの要素も CSS カウンタも使わないため、番号のために行数分の DOM を積まない
- 番号の列は本文と同じ行送りで重ねる。文字サイズと行送りは両者が継承する `.md-code-body` に置き、上下の余白は `.md-code-gutter`（`padding` の上下）と `.md-code-pre` で同じ値にする（`client/src/styles/index.css`）
- 横スクロールでも左端に残す（`position: sticky`）。下を本文が通るため背景は不透明（`--c-panel`）にする
- 番号は読み上げの対象にしない（`aria-hidden`）し、コピーにも選択にも入らない（`user-select: none`）。コピー操作は従来どおり `CopyButton` が本文（`text`）だけを渡す
- 行数は本文から数える（`codeLineCount`）。番号は本文の行ボックスと 1 対 1 にし、**本文が空のときだけ 0 行**で、番号の列もヘッダの `N 行` も出さない（空白だけの本文も行は描かれるので数える。ファイルプレビューは本文を正規化してから渡すため、空のファイルの判定は変わらない）
- 生成中のカーソルは本文の後ろに付く。本文が空か改行で終わるときはカーソルが次の行に載るため、その行の番号も出す
- 図（mermaid）の解析に失敗して原文を出す場合も同じ描画になる（番号が付く）

## インラインコードのファイル参照

コードスパンは、assistant 本文でファイル参照として解決できたときだけ操作要素（`button`）にする。字面の判定・面ごとの解決・クリック後の導線（要求の寿命・モードの切替・パネル / sheet の開き方・focus）は [file-tree.md](file-tree.md#メッセージからの導線ファイル参照) を正とし、ここには描画側の契約だけを置く。描画上の採否は `client/test/markdownFileRef.test.ts` が検査する。

- **操作要素にするのは assistant 本文だけ**。user 本文は `MarkdownView` を通らず（`MessageView` が `whitespace-pre-wrap` で出す）、コードスパンも操作要素にしない
- **解決先は 2 種類ある**（作業フォルダ面 = cwd 相対、スキル面 = 共通スキル配下の絶対パス。判定は [file-tree.md](file-tree.md#解決面の種別と座標)）。描画側はどちらも同じ `button` にし、**`title` で開く先を種別に合わせる**（`作業フォルダで開く` / `スキルで開く`）
- **Markdown リンクの children は対象外**。`` [`./index.html`](https://example.com) `` の code は従来どおり `<a>` の中の `code` で、`button` を入れない。`strong` / `em` / `del` の入れ子にも同じ印（`MarkdownView` の `inLink`）を伝搬する
- **長文のプレーン表示フォールバック（`MARKDOWN_MAX_LENGTH` 超）は対象外**。解析も描画もしないため code を作らない
- 参照と判定されない字面（`localStorage` など）と `FileRefProvider` の外は、従来どおりの `code` で描く。区切りを持たない裸名は、作業フォルダ直下の一覧に通常ファイルとして載っているときだけ参照にする（[file-tree.md](file-tree.md#作業フォルダ直下の一覧)。裸名の除外はコードスパンの解決だけで、[画像の src 解決](#画像の-src-解決) には掛けない）。一覧を渡さない面（設定 → スキルの本文）は裸名を採らない
- 操作要素は `type="button"` の `button` で、内側は従来の `code` のまま。Tab 移動 / Enter / Space / 可視 focus / 読み上げ名（字面）を持つ。見た目は `.md code` のチップのまま、`.md-fileref code` が rest から操作要素と分かる cue を足す（`.md-fileref`、`client/src/styles/index.css`）
  - rest: リンクと同じ `--c-accent-text` の文字色 + 下線（色覚に依存しない cue）+ アクセント寄りの枠（`--c-focus` 50% + `--c-line` 50%）。非操作の code は `--c-ink` + 下線なしなので区別できる
  - hover / `:focus-visible`: 枠を `--c-focus` へ、面を `--c-accent-wash` へ / `--c-focus` の outline。文字色と下線は rest のまま
  - 枠は補助に留める。50% 混色は soft 面で 3:1 に届かないテーマ（midnight / daylight / sakura / sky）があり、識別の主役は文字色（soft 面で全テーマ 4.50:1 以上）と下線のため
- **確認中と失敗の状態はクリック元の code が持つ**（`InlineFileRef` の state）。参照と理由は 1 つの `span` にまとめ（段落の中で理由が別の参照に属して見えないようにする）、押すと面を開く前に実在を確認する。確認中は `aria-busy` と `.md-fileref[aria-busy="true"] code` の薄い表示だけにする（確認中の文字を足すと段落の折り返しが動いて押下位置から逃げるため）。失敗したときは参照の直後に `.md-fileref-note` の 1 行（不存在 / 拒否 / 確認不能の文言）を出す。専用の live region は足さず、`ChatArea` の `aria-live` に任せる（順序と分類の契約は [file-tree.md](file-tree.md#クリックと要求)）
- **ダウンロードのアイコンは参照の兄弟に置く**（`button` を入れ子にしない）。名前とアイコンを 1 つの `inline-flex` の塊（`.md-filepair`）に包み、折り返しで別の行に離れないようにする（ボタンのような atomic inline の前後は常に折り返せるため、U+2060 のような結合文字では止まらない）。見た目は小さく保ち、当たり判定は疑似要素で横へだけ広げる（`.md-filedl`）。広げる範囲は組の内側、つまり自分の余白より 1px 内側までで、縦は広げない（疑似要素は静的な兄弟より前面に描かれるため、隣の参照や折り返した次の行の参照まで覆うと、そちらを押してもこのボタンが反応する。見出しは行間が詰まり、組の高さと行の高さが同じになる。サブピクセルの丸めで境界の外 1px 弱まで当たるため、余白いっぱいにも広げない）。当たり判定は幅約 34px × 高さ約 20px で、44px にも 24px にも縦は届かない。隣を覆わないことを優先したトレードオフ。読み上げ名は `<実名> をダウンロード`。押下中は `aria-busy` と薄い表示で、失敗は参照の直後の `.md-fileref-note` に 1 行出す（開く操作の失敗と同じ場所を共有する）。出す条件と実名の決め方は [file-tree.md](file-tree.md#作業フォルダ直下の一覧)
- 字面が参照かどうかは描画層（`client/src/components/markdown/FileRefLink.tsx` の context）が決める。`MdInline` の `code` は字面だけを持ち、parser と `lib/markdown/` はファイル参照を知らない（原則 4 を保つ）

## Markdown リンクのファイル参照

`[設計](docs/design.md)` のように作業フォルダのファイルを指す Markdown リンクは、インラインコードと同じ導線でファイルタブを開く。字面の採否・面ごとの解決・クリック後の導線は [file-tree.md](file-tree.md#markdown-リンク) を正とし、ここには描画側の契約だけを置く。

- リンクは `<a>` のまま描き、解決できたときだけ `preventDefault` でタブを開く（`href` の遷移先はアプリ origin の 404 になる）。解決できないリンクは従来どおり `<a target="_blank">` のまま
- 解決できたリンクには `class="md-filelink"` と `title`（Markdown の title が無ければ `作業フォルダで開く` / `スキルで開く`）を付け、確認中は `aria-busy` と `.md-filelink[aria-busy="true"]` の薄い表示、失敗時は参照の直後に `.md-fileref-note` を出す（状態は `MarkdownLink` が持つ）。確認中に文字は足さない（段落の折り返しが動いて押下位置から逃げないため）
- リンクの children の code は操作要素にしない（入れ子の操作要素を作らない。`inLink` の印をそのまま通す）
- 解決後に cwd 直下の実在ファイルを指すリンクには、インラインコードと同じダウンロードのアイコンをリンクの兄弟として添える（条件は [file-tree.md](file-tree.md#作業フォルダ直下の一覧)）

## 画像の拡大表示

本文の画像（Markdown の `![alt](src)` と、許可リストを通った生 HTML の `img`）は、クリックでライトボックスを開く。実装は `client/src/components/ImageZoom.tsx` の `ZoomableImage` が持ち、Markdown 側は import して使うだけにする。`components/markdown/` は `client/test/markdownSafety.test.ts` が `document.` とインライン style を禁止して走査するため、DOM に触る部品をここには置かない（`MarkdownView` へコールバックも引き回さないので、ブロック単位の `memo` にも影響しない）。

- サムネイルの高さは `max-height: min(50dvh, 360px)` で抑える（`client/src/styles/index.css` の `.md img, .md-img`）。`generate_image` の出力（1024x1024 前後、縦長もある）を本文列の幅（最大 760px）いっぱいで描くと画像 1 枚で会話が埋まるため。幅は `max-width: 100%` と `height: auto` のままで比率を保って縮む。リンクの中の素の `img` にも同じ上限がかかる
- サムネイルは `type="button"` の `button` で、読み上げ名は `<alt> を拡大表示`。開いた `dialog` は `createPortal` で `document.body` へ出す。段落（`<p>`）の中に `<dialog>` を置くと DOM が不正になるうえ、`.md img` の枠・角丸が拡大画像にも当たる
- 読み込みに失敗した画像（intrinsic 幅を持たない）は `button` で包まず、その場（段落 / `<li>`）へ直接置く。`button` は fit-content の包含ブロックなので、包むとサムネイルが alt テキスト幅まで縮み、失敗時の見え方（段落幅）が変わるため。ただし生成画像の自動プレビューは失敗時に画像を描画しない（[image-generation.md](image-generation.md#生成物のキャプション)）
- 開くのは `showModal()`（終了とフォーカス拘束は標準挙動）。閉じるのは Escape / 背景クリック（`event.target` が dialog 自身のときだけ）/ 閉じるボタンで、`onClose` で state を落とし、サムネイルへ focus を戻す。Escape は中央モーダルと同じ殻（`ModalDialog`）を通し、`stopPropagation` で App の Escape（設定ページからチャットへ戻る）へ渡さない。閉じるのは退場アニメの終了と同じ描画（[ui-layout.md](ui-layout.md#確認と入力のダイアログ)）
- 拡大画像は viewport に収まる範囲で最大にし、intrinsic size は超えて引き伸ばさない。dialog 自身は背景透明の全画面で、減光とぼかしは既存の `dialog::backdrop` に任せる
- 見た目は `variant` で切り替える（`markdown` は `md-img`、`attachment` は枠・角丸を自分で当てる、`chip` は入力欄のチップの 28px（`size-7`）と角丸）。例外は透過の下地で、コンテンツ生成の試行だけが `checker` を渡す（`image-canvas-bright`）。呼び出し側は `src` / `alt` / `title` / `variant` / `singleColumn`（添付のサムネイルだけが渡す）/ `checker` / `hideOnError`（生成画像の自動プレビューだけが渡す）だけを渡し、className は渡さない（`shadcn/no-restyle`）
- ストリーミング中は、同じブロックの再描画で画像が同じ位置にあれば開いたまま（state は部品が持つ）。位置が変わって unmount された場合は閉じる（開いたままを保証しない）

### リンクの中の画像（対象外）

`<a>` の中に `button` は置けないため、リンクとして動く画像は従来どおり素の `img` のままにする。次の 3 通りがある。

- `[![alt](img)](url)` — ラベル内の Markdown 画像は解析側が画像にしないため、字面のまま `<a>` の中に出る
- `[<img src="…">](url)` — Markdown のリンクの children は `inLink` として `html` ノードへ渡す（`MarkdownView` の `case "html"`）
- `<a href="…"><img …></a>` — `HtmlInline` が自身の `a` の子へ同じ印を伝搬する（入れ子の `span` などにも通す）

`HtmlInline` の `a` の子だけを見ても `<a>` の中の `button` は防げない。Markdown のリンクはラベルに生 HTML を書ける（`client/src/lib/markdown/inline.ts` の `scanInline` がラベル内の HTML も解析する）ためで、2 つ目の経路が必要になる。

## 画像の src 解決

assistant 本文の `![alt](src)` は、次の 3 段で配信 URL へ解決する（`client/src/components/markdown/MarkdownImageRefs.tsx`）。生成した画像（[image-generation.md](image-generation.md)）を `![cafe](generated/cafe.png)` のように cwd 相対で示せるようにするための導線で、`src` が解決できなければ従来どおりそのまま描く。**コードスパンの裸名の除外（[file-tree.md](file-tree.md#字面の判定matcher)）はここには掛けない**ので、`![cafe](cafe.png)` も cwd 相対で解決する。

1. `resolveFileRef(src, rootCwd, cwd)` で cwd 相対へ（`client/src/lib/fileRef.ts`）。**コードスパンの `resolveFileRefTarget`（面の種別つき）は使わない**（戻り値を面の種別つきに変えると画像 URL が壊れるため。共通スキル配下の画像はコードスパンから開く）
2. `fileTreeFetchPath(cwd, resolved)` で root 相対へ（`client/src/lib/fileTree.ts`）
3. `fileRawUrl(rootRelative, imageVersion)` で版付き URL へ（`client/src/api/files.ts`。App が `useMarkdownImageRawUrl` を通して注入する）

解決の結果は配信 URL と root 相対パスの両方（`MarkdownImageResolution`）で、**root 相対パスは生成物のキャプションの対応付けにも使う**（同じ provider の値を 1 回の解決で使い、二重に解決しない）。キャプションは `MarkdownCaptionProvider`（チャット本文だけが張る）の対応表を root 相対パスで引く（[image-generation.md](image-generation.md#生成物のキャプション)）。ファイルプレビューは同じ画像 provider を共有するがキャプションの provider を張らないため出ない。

- **`client/src/api/http.ts` は module 評価時に `location.origin` を読むため、`components/markdown/` から直接 import しない**（`react-dom/server` の静的描画テストが落ちる）。既存の `FileRefProvider` と同じ形で resolver context から `rawUrl` を受け取り、`components/markdown/` は `resolveFileRef` と `fileTreeFetchPath` だけを呼ぶ
- App は `useMarkdownImageRawUrl(ChatState.runEndSeq)` の返す `rawUrl` を渡す。このフックは `useImageVersion` の[共有採番](api-files.md#画像配信raw)で版を得て、`useCallback` で URL ビルダーを保つ。`runEndSeq` は `run_end` と `running` を抜けた `resync` で進む更新の合図で、その数値を版として直接使わない。同じ mount では版が変わったときだけ `v` query が変わる（通常の再描画やストリーミングでは変えない）。provider の `useMemo` は `rawUrl` の変更を拾い、ライトボックスもサムネイルと同じ解決済み `src` に追随する
- `Cache-Control: no-store` でも同一 document 内の同じ画像 URL は再取得されないため、この版で URL を変える。ファイル単位の版ではなくセッション単位なので、run 終了ごとに表示中の履歴画像も取り直す。完全なスナップショットは持たず、生成時点の表示を保つには[一意ファイルを残す運用](image-generation.md#会話履歴を保つ生成手順)を使う
- 外部 URL / `..` / cwd 外の絶対パス / 拡張子のない字面は `resolveFileRef` が解決せず、素の `src` のままになる（外部の画像は `safeUrl` がパース段階で弾き、Markdown の原文表示に落ちる）。**共通スキル配下の絶対パスも `resolveFileRef` のままでは不採用**（cwd 外のため）で、画像としては描画されない
- リンクの中の画像（`[![alt](img)](url)` など）は従来どおり素の `img` で、クリック拡大の対象外

**ファイルプレビュー（`.md` タブ）は基準が違う**。`MarkdownImageProvider` の代わりに同じ context を `MarkdownFileImageProvider`（`dir` + `rawUrl`）で包み、相対 `src` を**表示中のファイルのディレクトリ基準**で root 相対へ解決する（`client/src/lib/markdownAsset.ts` の `resolveMarkdownAssetPath`。詳細と制限は [file-preview.md](file-preview.md#markdown-プレビュー)）。先頭の `/` はワークスペース root からの絶対パスで、`..` は workspace root で止める。

## 解析の上限（ストリーミング対策）

本文は SSE で伸びるため、1 フレームの作業量に上限を置く。上限を超えた部分は解析せず原文表示にする（無言で消さない）。

| 上限 | 値 | 場所 |
| --- | --- | --- |
| 本文全体（これを超えると Markdown にせずプレーン表示） | 200 KB | `MARKDOWN_MAX_LENGTH` (`parse.ts`) |
| コードブロックのハイライト | 40 KB | `HIGHLIGHT_MAX_LENGTH` (`highlight.ts`) |
| 1 段落で試す区切り（強調・リンク・コードスパン・数式）の回数 | 2000 | `inline.ts` |
| 1 段落で生 HTML を走査する文字数 | 20000 | `inline.ts` / `html.ts` |
| 1 段落でインライン数式の判定に使う文字数（探索した分だけ減る） | 20000 | `MAX_MATH_STEPS` (`inline.ts`) |
| インライン数式 1 つの探索範囲（開きの位置から閉じを探す距離） | 4096 | `MAX_MATH_SPAN` (`inline.ts`) |
| 数式 1 つの中身の文字数 / ノード数（解析本体。実質はブロック数式に効く） | 20000 / 4000 | `LATEX_MAX_LENGTH` / `LATEX_MAX_NODES` (`latex.ts`) |
| 図フェンスのソース文字数 / ラベル 1 つの文字数 | 20000 / 120 | `DIAGRAM_MAX_LENGTH` / `DIAGRAM_MAX_LABEL` (`diagram.ts`) |
| 図のラベル 1 つの折り返し行数 | 6 | `DIAGRAM_MAX_LINES` (`diagram.ts`) |
| flowchart のノード数 / エッジ数 | 60 / 120 | `DIAGRAM_MAX_NODES` / `DIAGRAM_MAX_EDGES` (`diagram.ts`) |
| sequenceDiagram の参加者数 / メッセージ数（Note を含む） | 20 / 60 | `DIAGRAM_MAX_PARTICIPANTS` / `DIAGRAM_MAX_MESSAGES` (`diagram.ts`) |
| 生 HTML の入れ子 / インライン記法の入れ子 | 8 段 | `html.ts` / `inline.ts` |

同じハイライタ (`highlight.ts`) をファイルプレビューも使う。ファイル側は取得した本文全体を 1 回だけ変換し、上限は別に定義する（[file-preview.md](file-preview.md)）。

未終端のフェンスは `closed: false` として「生成中…」表示にし、本文は途中までハイライトする（閉じたフェンスに戻ればコピー操作が出る）。図は閉じたフェンスだけを描画し、閉じるまではコードブロックのままにする。ブロック単位の `memo` により、伸びているブロック以外は再解析しない。

数式は `parseMarkdown` と `parseInline` の段階で解析し終える（`MdBlock` / `MdInline` が `MathNode` を持つ）。`MathView` は AST からレイアウトモデルを作るところだけを `memo` の入力単位で行い、再描画のたびに解析し直さない。

assistant 本文のストリーミング中は、表示に渡す本文の更新を `STREAMING_MARKDOWN_THROTTLE_MS` の間隔（先頭と確定時は待たずに即時）にまとめ、解析の回数を抑える（`client/src/lib/streamingMarkdown.ts` / `client/src/hooks/useStreamingMarkdownText.ts`）。rAF ごとに解析すると長い本文ではフレームごとに再解析が走るため、固定間隔にした。間引くのは表示だけで、コピー・保存・送信に使う本文は `bubble.text` の全文のままにする。

## 数式（LaTeX サブセット）

分数・根号・上下限・行列を CSS（flex / grid / 罫線）だけで組む。KaTeX は使わない。

| 種類 | 記法 |
| --- | --- |
| 構造 | `\frac{}{}` `\sqrt{}` `\sqrt[n]{}` `\left…\right`（`( ) [ ] \{ \} | .`）`\text{}` `{}` |
| 大型演算子 | `\sum` `\int` `\prod` `\lim`（`_` `^` は上下に積む） |
| 行列 | `\begin{pmatrix}…\end{pmatrix}`（`&` が列、`\\` が行）`\begin{cases}…\end{cases}` |
| 上下付き | `^` `_` |
| 空白 | `\quad` `\qquad` |
| 関数名（立体） | `\log` `\ln` `\sin` `\cos` `\tan` `\exp` `\max` `\min` |
| 記号 | ギリシャ文字（`\alpha`〜`\Omega`）と `\le \ge \ne \pm \times \cdot \div \to \infty \partial \nabla \approx \equiv \in \subset \cup \cap \forall \exists \Rightarrow \Leftrightarrow \cdots \ldots` |

- インライン数式は `$…$` と `\(…\)` の 2 通り。`$…$` は 3 条件すべてのときだけ数式にする: ① 開き `$` の直後が空白でない ② 同じ段落内に閉じがあり、その直前が空白でない ③ 解析が成功する
- ① ② は `$` 専用の条件（通貨記号と衝突させないため）。`\(…\)` は区切りが衝突しないので空白を見ず、`\)` があれば数式にする（`\( x \)` も数式になる）
- ①② が欠けた `$` は地の文のまま、③ で落ちたときだけ記法ごと原文（`literal` → `<code class="md-lit">`）にする
- ①② は前後の空白しか見ないため、空白の無い通貨記号が同じ段落に 2 つ以上あると数式として解釈されうる
- インライン数式 1 つの探索範囲は 4096 文字まで（`MAX_MATH_SPAN` = 開きから閉じを探す距離）。超えると閉じを見つけられず地の文のまま残るので、`$…$` / `\(…\)` の中身は 4094 文字が実質の上限になる（解析本体の 20000 文字はブロック数式に効く）
- 解析に失敗したとき（引数不足 / 閉じない環境 / 上限超過 / 未対応コマンド）は例外を投げず、原文を等幅で出す。ブロックは `$$` を含む原文を改行ごと出す
- 記号の表（`ATOMS` / `OPERATORS` / `BIGOPS`）は `Object.hasOwn` で引く。`\constructor` のような `Object.prototype` の名前を命令として拾うと、文字列でない値が AST に入り、描画側で例外になる
- 行列の列数は 6 まで、括弧の拡大は 4 段階まで。高さは実寸を測らず、分数・大型演算子・行列の段数から決める（同じ入力からは必ず同じレイアウトになる）
- 地の文・未終端の `$$` は数式にせずそのまま出す（未終端の `$$` は段落の中の文字になる）

## 図（Mermaid サブセット）

フェンス言語が `mermaid`（大文字小文字は問わない）で、かつフェンスが閉じているときだけ SVG にする。`plantuml` などの他の言語は従来どおりコードブロックにする。

| 種類 | 記法 |
| --- | --- |
| flowchart | 先頭行 `flowchart TD` / `flowchart TB`（TD と同じ）/ `flowchart LR`。別名 `graph` も同じ文法 |
| ノード形状 | `id[テキスト]`（角丸矩形）/ `id(テキスト)`（丸め）/ `id{テキスト}`（ひし形。アクセント色）/ `id((テキスト))`（円）/ 裸の `id`（矩形、ラベルは id） |
| エッジ | `A --> B` / `A -.-> B`（破線）/ `A -->\|ラベル\| B` / `A -.->\|ラベル\| B` / チェーン `A --> B --> C` |
| sequenceDiagram | `participant X as ラベル` / `participant X`（ラベルは id）/ `A->>B: テキスト` / `A-->>B: テキスト`（破線）/ 自己メッセージ `A->>A: テキスト` / `Note over A: テキスト` / `Note over A,B: テキスト` |

- `%%` の行コメントと空行は無視する。ノードの並びは初出順で、同じ id を裸で参照しても既存のラベルは消えない（形状つきの宣言が後から来たらそちらを採る）
- id は英数字と `_` だけにする（`-` は矢印と衝突するため使えない）。日本語のラベルは `[]` `()` `{}` `(())` の中に書く
- ラベルは字面どおりに扱い、実体参照はデコードしない。区切り文字（`]` `)` `}`）はラベルに含められない
- ラベルは文字幅の見積もりで決定的に折り返す（空白があれば語の境界で、語が 1 行に収まらないときは 1 文字単位）。ノード / 参加者ボックスの高さは行数から決まり、ひし形・円は行数に応じて高さ・直径も伸びる
- 折り返しは最大 6 行。6 行に収まらないラベルは例外にせず図全体をソース表示にする（ひし形・円は 1 行に入る幅が狭いため、長いラベルでは矩形より先にこの上限に当たる）
- ラベルは 120 文字まで。折り返した各行の矩形もキャンバスの計算に含めるので、テキストが SVG の外へ出て切り落とされることはない
- `subgraph` `end` `direction` `style` `class` `classDef` `click` `linkStyle` は予約語として行ごとエラーにする（未対応の記法を黙って 1 ノードに化けさせない）
- **解釈できない非空行が 1 つでもあれば図全体をソース表示にする**（行を黙って落とさない）。`flowchart BT` / `flowchart RL` と `gantt` / `pie` / `classDiagram` / `stateDiagram` / `erDiagram` / `mindmap` / `journey` も同じ
- 解析に失敗したときは例外を投げず、`CodeBlock`（`lang="mermaid"`）で原文を出して「未対応の記法のためソースを表示しています（対応: flowchart / sequenceDiagram）」を 1 行添える

レイアウトはランク割り当て（後退エッジを除いた最長路）と文字幅の見積もり（ASCII 0.62em / 全角 1em / その他 0.72em）だけで決める。`document` / `canvas` / `measureText` は使わない。

- 同じ入力からは必ず同じモデル（座標・順序まで一致）になる。ノードの寸法はラベルから決まる（上限あり）ので、幅だけが変わる
- エッジは直交（縦 → 横 → 縦）で、ノードの境界から出て境界で止まる。矢印は SVG の `marker` で描き、`id` は `useId()` で図ごとに一意にする
- エッジのラベルは、自分のものも含めたどのエッジの線分（矢印の先を含む）とも、他のラベルとも、ノードとも重ならない位置へ置く（余白 3px）。仮置きの位置がぶつかるときは「帯の中で左右 → 上下 → 図形の外側のマージン」の順に決定的に動かす（外へ出た分はキャンバスが広がる）。どこにも置けないときは重ねて描かず、図全体をソース表示にする
- 自己ループのラベルは周回の横に仮置きし、同じノードから出る他エッジの縦線と重なるときは衝突解決で動かす
- 折れはランク間のすき間で作るので、隣のランクへのエッジは線がランクの帯を横切らない。2 ランク以上先へ進むエッジと戻る向きのエッジは、ランク軸に直交する外側のレーン（全ノードの左外 / 右外）へ回り込ませ、同じ側を使う 2 本目以降は 1 本ずつ外へずらす。**よってどのエッジもノードの矩形を横切らない**
- 行き先が最上段・出発点が最下段のときは図の外側に専用の帯を取る（必要な分だけ `normalize` がキャンバスを広げる）。自己ループはランクの下のすき間へ落として描く（隣のノードを横切らないように）
- 戻る向きのエッジはランクの計算には後退エッジとして使わない（そのまま使うとランクが際限なく伸びるため）
- sequenceDiagram は参加者ボックスを等間隔に並べ、破線のライフラインを下へ伸ばし、メッセージを入力順に行間隔で置く。Note は対象の参加者幅（`Note over A,B` は 2 人の幅）に広げたアクセント色の破線枠にする
- SVG は実寸の `width` / `height` と `viewBox` を持ち、内容 + 余白で決まる。種別ラベル（`mermaid · flowchart TD` / `mermaid · sequenceDiagram`）と、生 Markdown をコピーするボタンを `figcaption` に出す
- SVG には `role="img"` と種別ラベルの `aria-label` を付ける。横に長い図は折り返さず、`.md-diagram-body` を横スクロールにする

## 生 HTML の許可リスト

タグを自前でトークン化し、許可したタグだけを React 要素へ写す。挙動は 3 段階に分かれる。

| 入力 | 表示 | 理由 |
| --- | --- | --- |
| `<b>太字</b>` | **太字** | タグを描画する |
| `<span style="color:red">x</span>` | x | タグは描画し、装飾・識別属性（`style` / `class` / `id` / `on*`）は落とす |
| `<div>x</div>` / `<script>…</script>` | `<div>x</div>` | 許可外のタグはタグごと原文（実行も描画もしない） |
| `<a href="javascript:…">x</a>` | `<a href="javascript:…">x</a>` | URL が不正ならタグごと原文 |
| `<b>閉じない` | `<b>閉じない` | 対応する閉じが無ければ開始タグだけ原文。自動補完はしない |

- 許可タグ: `b strong i em u s del ins code kbd mark small sub sup span a br hr img`
- 内容に意味を持つ属性は `a[href,title]` / `img[src,alt,title]` だけを通す。リンクには `target="_blank" rel="noreferrer noopener"` を強制する
- URL は http / https / mailto / 同一オリジンの相対パスのみ。`img` は相対パス（＝同一オリジン）だけを描画する（外部 URL は CSP `img-src 'self' data:` で読み込めず、無言で壊れるため原文表示にする）
- 色やサイズはテーマ側の CSS が決める。`style` 属性は CSP でも動かないため、そもそも通さない

Markdown 記法側の URL（`[t](url)` / `![alt](src)`）も同じ `safeUrl` を通す。不正な URL のリンクは記法ごと原文表示（等幅）に落とす。

## テーマ

- シンタックスの色は 6 テーマすべてが `--c-syn-{key,str,num,com,fn,type,op}` を定義し、`.tok-*` クラスだけを付ける（`client/src/styles/index.css`）。インライン `style` は使わない
- 数式は `.math-inline` / `.math-block` / `.frac` / `.bigop` / `.sqrt` / `.matrix` / `.mtx` / `.cases` / `.delim` / `.mat` / `.mop` のクラスだけで組み、色は既存の `--c-ink*` / `--c-line*` / `--c-accent*` を使う（新規カラートークンは増やさない）
- 図は `.md-diagram*` のクラスだけで組み、色は既存の `--c-panel` / `--c-soft` / `--c-raised` / `--c-line*` / `--c-ink*` / `--c-accent*` を使う（同じく新規トークンは増やさない）
- 言語判定・トークン分解・上限は `client/test/markdownHighlight.test.ts`、各テーマでの可読性は [GUI 受入](testing.md#gui-の最小受入) で確認する
- 横に長いコード / 数式は折り返さず、その要素だけ横スクロールする
- 表は全セルを `white-space: normal` / `word-break: normal` で語の境界（和文は文字間）で折り返し、読み幅に収める。本文の `.md` の `word-break: break-word` は残し、表のセルだけで打ち消す。`overflow-wrap: break-word` は min-content 幅を縮めない緊急折り返しとして残す
- 表のセルは `min-width: 5em`（12px フォントで padding・border を含む約 60px、内容は約 39px）を下限にし、和文の列も 1 文字幅まで縮ませない。収まらない表は `.md-table-wrap`（`overflow-x: auto` / `scrollbar-thin`）だけで横スクロールする。長い URL / パスの通常の改行機会はブラウザーに依存し、列の多い表は短い値だけでも desktop で横スクロールになり得る
- 原文表示の `md-lit` は CSS を持たない目印で、見た目は `.md code` が担う。Tailwind が生成するクラスではないため `.oxlintrc.json` の `shadcn/no-unknown-classes` の `allow` に登録する（`@utility` を宣言しても生成される CSS が無い）

## テスト

| テスト | 固定すること |
| --- | --- |
| `client/test/markdownParse.test.ts` | 見出し / 段落 / リスト / 引用 / 表 / フェンス / 未終端 / CRLF / 空行 / 例外を投げない |
| `client/test/markdownInline.test.ts` | 強調の入れ子 / コードスパン / リンク / 自動リンク / エスケープ / 改行 / 無言で消さない |
| `client/test/markdownHtml.test.ts` | 許可リスト / 属性の除去 / `on*` `javascript:` の拒否 / 未閉じは原文 / `safeUrl` |
| `client/test/markdownHighlight.test.ts` | 言語判定 / 未知言語と上限超過 / トークンが入力を欠落させない / 言語ごとの塗り分け (C のプリプロセッサ・型名 / 単一引用符の文字定数・ライフタイム・桁区切りの区別) |
| `client/test/codeLines.test.ts` | 行数の数え方（本文の行ボックスと一致する / 空の本文と空白だけの本文 / 生成中のカーソルの行）/ 行番号の列 |
| `client/test/markdownCodeBlock.test.ts` | 空・生成中・複数行の行数と番号（SSR）。行数・コピー本文は codeLines の純関数で検査 |
| `client/test/markdownTable.test.ts` | 表のヘッダ・本文のセルを列順に描画（SSR）。折り返しと横スクロールはブラウザで確認 |
| `client/test/markdownLatex.test.ts` | `\frac` `\sqrt` 上下限 行列 cases の AST とレイアウトモデル / 決定性 / `$` の判定と通貨記号 / `$$` のブロック検出 / 失敗が `ok: false` になる / 例外を投げない |
| `client/test/markdownDiagram.test.ts` | 形状 4 種 / エッジの種類とラベル / チェーン / TD と LR のランク方向 / 境界で止まるエッジ / 戻るエッジと外側レーン / エッジラベルと線の余白 / 長いラベルの折り返しと 6 行上限 / sequenceDiagram の順序と Note / 決定性 / 未対応が `ok: false` になる / 上限 / 固定シードのランダム入力でエッジがノードを横切らずラベルも線に貫かれない / SSR した HTML にインライン style が出ない |
| `client/test/markdownSafety.test.ts` | `lib/markdown` と `components/markdown` に DOM 文字列の生成・インライン style が現れない（ソース走査） |
| `client/test/imageZoom.test.ts` | 本文画像の拡大操作名 / リンク内画像を button にしない（SSR）。dialog・Escape・焦点復帰はブラウザで確認 |
| `client/test/markdownImage.test.ts` | src の解決・未解決時の扱い・version ごとの URL（SSR） |
| `client/test/imageRefresh.test.ts` | 実フックの同一 mount での URL・callback の安定性 / run 終了・手動更新・面間の URL 非衝突 / 実 Markdown・FileBrowser の再 mount が古い URL へ戻らないこと（SSR） |

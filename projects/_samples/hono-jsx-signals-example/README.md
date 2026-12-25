# hono-jsx-signals-example

Hono の JSX と signals（`hono/jsx/signal`、experimental）を試すサンプル。

```bash
bun install
bun run dev
```

http://localhost:3000 を開く。`src/` を保存するとブラウザが自動で再読み込みされる（カウンターの値は初期化される）。

`bun run test` と `bun run typecheck` で確認する。

## ページ

| URL | 内容 |
| --- | --- |
| `/` | `signal` / `computed` のカウンター |
| `/bench` | 返答が流れるチャット画面を `useState` 版と `signal` 版で並べ、関数の実行回数と更新時間を比べる |
| `/chat` | BFF が少しずつ返す Markdown を、`useState` 版と `signal` 版のチャットで左右に表示して比べる |

### `/chat` の構成

- 入力欄は 1 つ。1 回の受信を両方に配るので、更新の回数はそろう。画面が狭いと上下に並ぶ
- 「片側ずつ実行」では `useState` → `signal` の順に別々に受信し、実行していない側は更新しない
- `useState` 版は一覧の state を丸ごと差し替える。メッセージの `memo` は切り替えられる
- `signal` 版は一覧が `signal<Message[]>`、本文がメッセージごとの `signal<string>`。受信中に再実行されるのは本文より内側だけ
- 時間は `flushSync` と `batch` で反映させるまで。レイアウトと描画は含まない
- 過去のメッセージは最大 10,000 件。処理が追いつかないと受信がまとめられて更新回数が減る。同時実行では画面の動きが遅い方にそろう
- 画面に出すのは直近 20 件だけ（古いものも state と DOM にはある）。全件を描くと、描画の重さで `signal` 版もカクつくため
- Markdown は自作の解析で JSX 要素にする（HTML 文字列を差し込まない）。書き終えたブロックは `memo` で再描画しない
- 対応する記法: 見出し、段落、リスト（入れ子は非対応）、コードブロック、引用、表、区切り線、インラインコード、太字、斜体、`http(s)` のリンク

## 構成

| Path | 役割 |
| --- | --- |
| `src/server/` | BFF。ページを JSX で返し、`static/` を配信する。`/api/reply` は固定の返答を流す（LLM は呼ばない） |
| `src/client/` | `hono/jsx/dom` で描画する画面。`static/` にビルドする |

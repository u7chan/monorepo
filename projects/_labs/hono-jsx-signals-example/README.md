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
| `/chat` | BFF が少しずつ返す Markdown を表示するチャット |

### `/chat` の構成

- 一覧は `signal<Message[]>`、本文はメッセージごとの `signal<string>`。受信中に再実行されるのは、その本文のコンポーネントだけ
- Markdown は自作の解析で JSX 要素にする（HTML 文字列を差し込まない）。書き終えたブロックは `memo` で再描画しない
- 対応する記法: 見出し、段落、リスト（入れ子は非対応）、コードブロック、引用、表、区切り線、インラインコード、太字、斜体、`http(s)` のリンク

## 構成

| Path | 役割 |
| --- | --- |
| `src/server/` | BFF。ページを JSX で返し、`static/` を配信する。`/api/reply` は固定の返答を流す（LLM は呼ばない） |
| `src/client/` | `hono/jsx/dom` で描画する画面。`static/` にビルドする |

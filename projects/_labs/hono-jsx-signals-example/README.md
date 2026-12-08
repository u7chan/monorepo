# hono-jsx-signals-example

Hono の JSX と signals（`hono/jsx/signal`、experimental）を試すサンプル。

```bash
bun install
bun run dev
```

http://localhost:3000 を開く。`src/` を保存するとブラウザが自動で再読み込みされる（カウンターの値は初期化される）。

## ページ

| URL | 内容 |
| --- | --- |
| `/` | `signal` / `computed` のカウンター |
| `/bench` | 返答が流れるチャット画面を `useState` 版と `signal` 版で並べ、関数の実行回数と更新時間を比べる |

## 構成

| Path | 役割 |
| --- | --- |
| `src/server/` | BFF。ページを JSX で返し、`static/` を配信する |
| `src/client/` | `hono/jsx/dom` で描画する画面。`static/` にビルドする |

# hono-jsx-signals-example

Hono の JSX と signals（`hono/jsx/signal`、experimental）を試すカウンターサンプル。

```bash
bun install
bun run dev
```

http://localhost:3000 を開く。`src/` を保存するとブラウザが自動で再読み込みされる（カウンターの値は初期化される）。

## 構成

| Path | 役割 |
| --- | --- |
| `src/server/` | BFF。ページを JSX で返し、`static/` を配信する |
| `src/client/` | `hono/jsx/dom` で描画するカウンター。`static/` にビルドする |

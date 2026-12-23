# browser-flow

共通の規約は [ルートの AGENTS.md](../../AGENTS.md)、使い方と構成は [README.md](README.md) を参照する。

## 進め方

- 意見を求められたときは見解だけを伝え、明示的な依頼なしに変更しない。
- 決まったルールは AI のメモリではなく、このファイルに書く。
- CI が重いので、PR は頼まれてから出す。マージはユーザーが行う。

## コード

- KISS / YAGNI。今必要な機能だけをシンプルに作る。
- 起動時のデータ取得は `src/client/index.tsx` から始め、コンポーネントの `useEffect` では取得しない。
- API の呼び出しと Signal の更新は `*-store.ts` にまとめ、コンポーネントは Signal を読んで表示する。
- 色は `src/client/ui/base.css` の変数を使い、タップできる要素の高さは `--control-height` に合わせる。

## 確認

- `tests/` は `src/` と同じフォルダー構成にし、共通の準備は `tests/helpers.ts` に置く。
- コミット前に `bun run check` を通す。成否は終了コードで確かめる。
- 画面の変更は `bun run demo` で、PC とスマホの幅を確かめる。

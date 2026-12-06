import { DownloadIcon } from "../icons";

/** 参照のボタンとは兄弟に置く (button を入れ子にしない)。見た目は小さく、当たり判定は CSS で広げる */
export function FileDownloadButton({ name, busy, onClick }: { name: string; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="md-filedl"
      aria-label={`${name} をダウンロード`}
      title="ダウンロード"
      aria-busy={busy}
      onClick={onClick}
    >
      <DownloadIcon small />
    </button>
  );
}

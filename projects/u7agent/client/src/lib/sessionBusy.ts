/**
 * 会話が実行中かどうかの判定を 1 か所に置く。BFF の `SessionStore.isBusy` と同じ集合 (実行 / キュー待ち /
 * 圧縮中) で、終端と `idle` は false。画面ごとに書き分けると片側だけ追随しない経路が残る。
 */
export function sessionBusy(runStatus: string): boolean {
  return runStatus === "running" || runStatus === "queued" || runStatus === "compacting";
}

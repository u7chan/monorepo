/**
 * 同時実行枠 (index) ごとの固定 3 ポート。空き探索だと閉じた検証用ポートを fixture が取り直してしまう。
 * 枠はプロセス間で排他され (concurrency.ts)、範囲外へは出さず埋まっていれば失敗させる。
 */
import { BROWSER_PORT_RANGE_END, BROWSER_PORT_RANGE_START, PORTS_PER_CALL } from "./limits";

export interface BrowserPorts {
  /** deny-all proxy の待受 */
  proxy: number;
  /** HTTP / WebSocket の fixture の待受 (両方で 1 ポートを共有する) */
  fixture: number;
  /** 接続が必ず失敗することを確かめるための、閉じたままのポート */
  closed: number;
}

/** 枠の番号から、その呼び出しが使う 3 ポートを決める */
export function browserPortsForSlot(index: number): BrowserPorts {
  if (!Number.isInteger(index) || index < 0) throw new Error(`枠の番号が不正です: ${index}`);
  const base = BROWSER_PORT_RANGE_START + index * PORTS_PER_CALL;
  if (base + PORTS_PER_CALL - 1 > BROWSER_PORT_RANGE_END) {
    throw new Error(
      `ブラウザの待受ポートが範囲 (${BROWSER_PORT_RANGE_START}-${BROWSER_PORT_RANGE_END}) を超えました: 枠 ${index}`,
    );
  }
  return { proxy: base, fixture: base + 1, closed: base + 2 };
}

/** レンジが受け入れられる呼び出しの数。同時実行の上限を収められるかを起動時に確かめる */
export function browserPortRangeCapacity(): number {
  return Math.floor((BROWSER_PORT_RANGE_END - BROWSER_PORT_RANGE_START + 1) / PORTS_PER_CALL);
}

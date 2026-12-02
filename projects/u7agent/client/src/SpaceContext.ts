import { createContext, useContext } from "react";
import type { Space } from "server";
import type { createSpaceApi } from "./api/sessions";

export type SpaceContextValue = {
  spaces: Space[];
  selected: Space;
  select: (id: string) => void;
  create: (name: string) => Promise<void>;
  /**
   * 追加スペースを箱ごと消す。成功したら一覧から外し、選択中を消したときは既定スペースへ切り替える。
   * `onSelectionReset` は選択の更新より先に呼ぶ (App の作り直しがその時点の URL を読むため)。
   */
  remove: (id: string, onSelectionReset?: () => void) => Promise<void>;
  /**
   * 並べ替えを保存する。応答はサーバーが採用した順の id で、既定スペースも含む
   * （`sortOrder` は応答に出ない。docs/api.md#スペース）。
   */
  reorder: (ids: readonly string[]) => Promise<readonly string[]>;
  /**
   * 改名。要求は 1 本の待ち行列で直列化し、応答の `space` で**一覧の該当行だけ**を差し替える
   * （応答待ちの間に作られた行や並べ替えの結果を巻き戻さない。docs/ui-layout.md#スペース）。
   */
  rename: (id: string, name: string) => Promise<void>;
  /** 改名に失敗した理由。設定 → 会話スペース が表示し、次の改名が成功したときか `clearRenameNote` で消す */
  renameNote: string;
  clearRenameNote: () => void;
  /**
   * 保存が返した順を現在の一覧へマージする。**渡されなかった行（既定スペース・保存待ちの間に作られた行）は
   * 元の位置に残す**（応答で一覧全体を置き換えず、作成・削除の差分更新を巻き戻さないため）。
   */
  applyOrder: (ids: readonly string[]) => void;
  /**
   * 一覧をサーバーの状態へ取り直す (会話の全削除でスペースが消えた後)。選択中のスペースが消えていても
   * 表示は `settleSelection` まで保ち、保存値だけを先に既定へ戻す (結果ダイアログごと作り直さないため)。
   */
  refreshSpaces: () => Promise<{ selectionLost: boolean }>;
  /** `refreshSpaces` が保留した切替を行い、切り替えたかを返す。`onSelectionReset` は選択の更新より先に呼ぶ (`remove` と同じ) */
  settleSelection: (onSelectionReset?: () => void) => boolean;
  api: ReturnType<typeof createSpaceApi>;
};

export const SpaceContext = createContext<SpaceContextValue | null>(null);

export function useSpace() {
  const context = useContext(SpaceContext);
  if (!context) throw new Error("会話スペースが選択されていません");
  return context;
}

export function useSpaceApi() {
  return useSpace().api;
}

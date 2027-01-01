/**
 * チャットのスキルポップアップ (desktop) の寸法。幅・高さの上限だけを持ち、位置の計算は native popover 共通の
 * `lib/popoverPlacement.ts` に任せる (Model / Effort も同じ計算を使う)。
 */

import {
  popoverAvailableHeight,
  popoverOpensAbove,
  popoverRightAlignedLeft,
  popoverTop,
  popoverWidth,
  type PopoverAnchor,
} from "./popoverPlacement";

/** 幅の上限 (px)。説明を持つ行を並べるため、⋯ メニュー / エージェント選択より広く取る */
export const SKILL_PICKER_WIDTH = 560;
export const SKILL_PICKER_MAX_HEIGHT = 640;
/** viewport の高さに対する上限の比。端末の高さが小さいときはこちらが効く */
export const SKILL_PICKER_HEIGHT_RATIO = 0.75;

export type SkillPickerRect = PopoverAnchor;

/** ポップアップの幅。viewport が狭いときは余白を残して縮める */
export function skillPickerWidth(viewportWidth: number): number {
  return popoverWidth(SKILL_PICKER_WIDTH, viewportWidth);
}

/**
 * 開く向きと高さの上限。上に開くのが既定で、入らなければ下へ倒す。上限は「設定した上限」「viewport の
 * 比」「そちら側の空き」の最小にする (その側でスクロールさせ、viewport の外へはみ出させない)。
 */
export function skillPickerLayout(
  anchor: SkillPickerRect,
  viewport: { width: number; height: number },
): { above: boolean; maxHeight: number } {
  const cap = Math.min(SKILL_PICKER_MAX_HEIGHT, viewport.height * SKILL_PICKER_HEIGHT_RATIO);
  const above = popoverOpensAbove(anchor, viewport.height);
  return { above, maxHeight: Math.min(cap, popoverAvailableHeight(anchor, viewport.height, above)) };
}

/** ポップアップの左端 (共有計算の別名)。右寄りの「＋」から開く幅広の面なので、右端をそろえる */
export const skillPickerLeft = popoverRightAlignedLeft;
/** ポップアップの上端 (共有計算の別名)。`height` は高さの上限を当てた後に測った実際の高さ */
export const skillPickerTop = popoverTop;

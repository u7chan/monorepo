// デプロイ欄が「何を選んだ状態で開き、押すと何が起きるか」を決める判定。

import type { ImageTagOption } from "../types/container";
import { findNewerImageTag, isOlderImageTag } from "./image";

export type DeployAction = "deploy" | "redeploy" | "rollback";

/**
 * 開いたときに選んでおくタグ。新しいビルドがあればそれを選び、無ければ稼働中のタグにする。
 * 稼働中のタグが一覧に無いとき (latest は API で除外される) は、先頭の不変タグにする。
 */
export function initialDeployTag(tags: readonly ImageTagOption[], currentTag: string): string {
  const newer = findNewerImageTag(tags, currentTag);
  if (newer) {
    return newer.tag;
  }

  return tags.some((option) => option.tag === currentTag) ? currentTag : (tags[0]?.tag ?? "");
}

export function describeDeployAction(
  tags: readonly ImageTagOption[],
  currentTag: string,
  selectedTag: string,
): DeployAction {
  if (selectedTag !== "" && selectedTag === currentTag) {
    return "redeploy";
  }

  return isOlderImageTag(tags, currentTag, selectedTag) ? "rollback" : "deploy";
}

/**
 * 折りたたんだときに見せるタグ。稼働中のタグは基準になるため、件数の外にあっても残す。
 */
export function collapseImageTags(
  tags: readonly ImageTagOption[],
  currentTag: string,
  limit: number,
): ImageTagOption[] {
  return tags.filter((option, index) => index < limit || option.tag === currentTag);
}

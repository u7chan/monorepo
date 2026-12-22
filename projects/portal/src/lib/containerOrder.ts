import type { Container } from "../types/container";
import { containerKey } from "./deployTracking";

/**
 * これまでに見せた並びへ、初めて見るコンテナを先頭に加えた並びを返す。
 * docker ps は新しく作られた順なので、そのまま使うとデプロイした行が先頭へ飛び、
 * 押した場所から結果が消える。
 */
export function extendOrder(
  order: readonly string[],
  containers: readonly Container[],
): readonly string[] {
  const known = new Set(order);
  const added = containers.map(containerKey).filter((key) => !known.has(key));
  return added.length > 0 ? [...new Set(added), ...order] : order;
}

export function sortByOrder(
  containers: readonly Container[],
  order: readonly string[],
): Container[] {
  const position = new Map(order.map((key, index) => [key, index]));
  return [...containers].sort(
    (a, b) => (position.get(containerKey(a)) ?? 0) - (position.get(containerKey(b)) ?? 0),
  );
}

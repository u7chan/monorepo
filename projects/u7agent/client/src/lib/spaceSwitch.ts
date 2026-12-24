import type { Space } from "server";

export type SpaceSwitchDeps = {
  /** 呼んだ時点の一覧と選択。確認を待つ間に他タブの全削除などで変わる */
  current: () => { spaces: readonly Space[]; selectedId: string };
  /** 切替で消える入力 (書きかけ・添付・音声) があるか */
  hasUnsentInput: () => boolean;
  confirm: (target: Space) => Promise<boolean>;
  /** 会話を持たない chat へ移る。作り直しがその時点の URL を読むので、選択より先に呼ぶ */
  navigateToChat: () => void;
  select: (id: string) => void;
};

/** 利用者によるスペースの切替。切り替えられないときは URL も選択も変えない */
export async function switchSpace(spaceId: string, deps: SpaceSwitchDeps): Promise<void> {
  const findTarget = () => {
    const { spaces, selectedId } = deps.current();
    return spaceId === selectedId ? undefined : spaces.find((space) => space.id === spaceId);
  };
  const target = findTarget();
  if (!target) return;
  if (deps.hasUnsentInput()) {
    if (!(await deps.confirm(target))) return;
    if (!findTarget()) return;
  }
  deps.navigateToChat();
  deps.select(spaceId);
}

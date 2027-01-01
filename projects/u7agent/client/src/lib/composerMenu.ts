/** 入力欄の「＋」メニューの項目・押せない理由・位置。描画は `components/composer/ComposerMenu.tsx` */
import type { ComposerSettings } from "./composerSettings";
import {
  POPOVER_MARGIN,
  popoverOpensAbove,
  popoverRightAlignedLeft,
  popoverTop,
  type PopoverAnchor,
} from "./popoverPlacement";
import type { RowMenuAction } from "./rowMenu";
import { SESSION_SKILL_UNAVAILABLE_NOTE, sessionSkillsNotice, type SessionSkillsState } from "./sessionSkills";

export type ComposerMenuKind = "attach" | "skills" | "compact" | "reset-context" | "clear-history";

export type ComposerMenuAction = Omit<RowMenuAction, "kind"> & { kind: ComposerMenuKind };

export type ComposerMenuInput = {
  skills: SessionSkillsState;
  /** 会話を作成済みか。未作成なら会話への操作を出さない */
  inSession: boolean;
  settings: Pick<ComposerSettings, "busyReason" | "contextEmpty">;
  /** 履歴のクリアだけを止める理由 (片付け待ちなど)。空なら実行できる */
  clearHistoryBlockedReason?: string;
};

export const CONTEXT_EMPTY_REASON = "コンテキストが空のため使えません";

function skillsAction(skills: SessionSkillsState): ComposerMenuAction {
  const base = { kind: "skills", label: "スキル" } as const;
  if (skills.status === "unavailable") {
    return { ...base, description: SESSION_SKILL_UNAVAILABLE_NOTE, descriptionKind: "disclosure", disabled: true };
  }
  const notice = sessionSkillsNotice(skills);
  if (notice?.warn) return { ...base, description: notice.text, descriptionKind: "disclosure", disabled: false };
  return { ...base, description: "選ぶと /skill: を入力します", descriptionKind: "note", disabled: false };
}

/** 区切り線で分ける単位の並び。押せない項目は隠さず、理由を説明行へ出す */
export function composerMenuSections(input: ComposerMenuInput): ComposerMenuAction[][] {
  const { skills, inSession, settings, clearHistoryBlockedReason = "" } = input;
  const inputActions: ComposerMenuAction[] = [
    {
      kind: "attach",
      label: "ファイルを添付",
      description: "最大10件、100 MiBまで",
      descriptionKind: "note",
      disabled: false,
    },
    skillsAction(skills),
  ];
  if (!inSession) return [inputActions];

  const contextBlocked = settings.busyReason ?? (settings.contextEmpty ? CONTEXT_EMPTY_REASON : undefined);
  const clearBlocked = settings.busyReason ?? (clearHistoryBlockedReason || undefined);
  return [
    inputActions,
    [
      {
        kind: "compact",
        label: "コンテキストを圧縮",
        description: contextBlocked ?? "これまでの会話を要約に置き換えて続けます",
        descriptionKind: "disclosure",
        disabled: contextBlocked !== undefined,
      },
      {
        kind: "reset-context",
        label: "コンテキストをクリア",
        description: contextBlocked ?? "履歴は画面に残し、モデルに渡る内容だけを空にします",
        descriptionKind: "disclosure",
        disabled: contextBlocked !== undefined,
      },
    ],
    [
      {
        kind: "clear-history",
        label: "会話履歴をクリア",
        description: clearBlocked ?? "履歴ごと消して、同じ会話を最初から始めます。元に戻せません",
        descriptionKind: "disclosure",
        danger: true,
        disabled: clearBlocked !== undefined,
      },
    ],
  ];
}

/** 「＋」の右端にそろえ、入力欄を覆わないよう上を優先して開く */
export function composerMenuPlacement(
  anchor: PopoverAnchor & Pick<DOMRect, "right">,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  return {
    left: popoverRightAlignedLeft(anchor, menu.width, viewport.width),
    top: popoverTop(anchor, menu.height, popoverOpensAbove(anchor, viewport.height), viewport.height),
  };
}

export const COMPOSER_MENU_MARGIN = POPOVER_MARGIN;

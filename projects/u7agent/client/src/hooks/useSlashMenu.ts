import { useEffect, useId, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { isImeComposing } from "../lib/composerKeys";
import type { ComposerMenuInput } from "../lib/composerMenu";
import { nextRowMenuIndex } from "../lib/rowMenu";
import {
  completeSlashSkill,
  exactSlashCommand,
  slashCommands,
  slashMenu,
  type SlashCommand,
  type SlashCommandKind,
  type SlashItem,
  type SlashMenu,
} from "../lib/slashMenu";

/** 入力欄の `/` 補完。打ち続けて絞り込むため、フォーカスは入力欄に置いたまま候補だけを動かす (docs/ui-layout.md) */
export function useSlashMenu({
  inputRef,
  value,
  input,
  recentSkills,
  enabled,
  onOpen,
  onReplace,
  onCommand,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  input: ComposerMenuInput;
  recentSkills: readonly string[];
  enabled: boolean;
  onOpen: () => void;
  onReplace: (value: string, caret: number) => void;
  onCommand: (kind: SlashCommandKind) => void;
}): {
  menu: SlashMenu | null;
  listId: string;
  activeKey: string | undefined;
  setActiveKey: (key: string) => void;
  choose: (item: SlashItem) => void;
  /** 候補の操作に使ったキーなら true (送信や既定動作へ流さない) */
  handleKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** 送信の前に呼ぶ。本文がコマンドだけなら実行し、true を返す */
  runExact: () => boolean;
  /** 手入力とカーソル移動のたびに呼ぶ。選択範囲がある間は null */
  noteCaret: (caret: number | null) => void;
  noteTyping: () => void;
  setFocused: (focused: boolean) => void;
} {
  const listId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [selectedKey, setActiveKey] = useState<string | null>(null);
  const { skills, inSession, settings, clearHistoryBlockedReason } = input;
  const { busyReason, contextEmpty } = settings;

  const candidate = useMemo(
    () =>
      enabled && caret !== null
        ? slashMenu(
            value,
            caret,
            { skills, inSession, settings: { busyReason, contextEmpty }, clearHistoryBlockedReason },
            recentSkills,
          )
        : null,
    [busyReason, caret, clearHistoryBlockedReason, contextEmpty, enabled, inSession, recentSkills, skills, value],
  );
  const menu = focused && !dismissed ? candidate : null;
  const open = menu !== null;
  const active = menu?.items.find((item) => item.key === selectedKey) ?? menu?.items[0];
  const startsWithSlash = value.trimStart().startsWith("/");

  // Esc で閉じた後に打ち続けても開き直さない。`/` が消えたら次の補完を受け付ける
  useEffect(() => {
    if (!startsWithSlash) setDismissed(false);
  }, [startsWithSlash]);

  useEffect(() => {
    if (open) onOpen();
  }, [onOpen, open]);

  const run = (command: SlashCommand) => {
    if (command.disabled) return;
    onReplace("", 0);
    onCommand(command.kind);
  };

  const choose = (item: SlashItem) => {
    if (item.type === "command") {
      run(item);
      return;
    }
    const next = caret === null ? null : completeSlashSkill(value, caret, skills, item.name);
    if (next) onReplace(next.value, next.caret);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const { isComposing, keyCode } = event.nativeEvent;
    if (menu === null || isImeComposing({ isComposing, keyCode })) return false;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (event.key === "Escape") {
      setDismissed(true);
    } else if (active === undefined) {
      return false;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const direction = event.key === "ArrowDown" ? "next" : "previous";
      const index = nextRowMenuIndex(menu.items.indexOf(active), menu.items.length, direction);
      setActiveKey(menu.items[index]?.key ?? null);
    } else if (event.key === "Enter" || event.key === "Tab") {
      choose(active);
    } else return false;
    event.preventDefault();
    // 拡大中の dialog へ Escape を渡さない (候補だけを閉じる)
    event.stopPropagation();
    return true;
  };

  const runExact = () => {
    if (!enabled || dismissed) return false;
    const command = exactSlashCommand(value, slashCommands(input));
    if (command === undefined) return false;
    if (command.disabled) {
      // 送信ボタンや末尾の空白で候補が閉じていても、押せない理由を見せる
      onReplace(command.name, command.name.length);
      inputRef.current?.focus();
    } else run(command);
    return true;
  };

  return {
    menu,
    listId,
    activeKey: active?.key,
    setActiveKey,
    choose,
    handleKeyDown,
    runExact,
    noteCaret: setCaret,
    noteTyping: () => setActiveKey(null),
    setFocused,
  };
}

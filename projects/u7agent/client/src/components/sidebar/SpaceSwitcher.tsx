import { useId } from "react";
import type { Space } from "server";
import { useAgentPickerPopover } from "../../hooks/useAgentPickerPopover";
import { usePopoverShell } from "../../hooks/usePopoverShell";
import { AGENT_PICKER_MARGIN } from "../../lib/agentPicker";
import { CheckIcon, GearIcon, SelectorIcon } from "../icons";
import { MenuItem } from "../MenuItem";
import { SidebarBrand } from "./SidebarBrand";

/** サイドバー先頭の会話スペースの切替。作成・改名・削除は持たず、一覧の下の導線から設定へ渡す */
export function SpaceSwitcher({
  spaces,
  selectedId,
  onSelect,
  onManage,
}: {
  spaces: readonly Space[];
  selectedId: string;
  onSelect: (id: string) => void;
  onManage: () => void;
}) {
  const menuId = useId();
  const triggerId = `${menuId}-trigger`;
  const selectedIndex = spaces.findIndex((space) => space.id === selectedId);
  const name = spaces[selectedIndex]?.name ?? "";
  const label = `会話スペース: ${name}`;

  const { listRef, size, place } = useAgentPickerPopover();
  const menu = usePopoverShell(place, AGENT_PICKER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size,
    openOnArrowKeys: true,
    openFocus: (items) => items[Math.max(selectedIndex, 0)] ?? null,
  });

  return (
    <>
      <button
        type="button"
        {...menu.triggerProps}
        id={triggerId}
        title={label}
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={menuId}
        popoverTarget={menuId}
        popoverTargetAction="toggle"
        className="group flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl px-1.5 text-left transition-colors outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus aria-expanded:bg-hover"
      >
        <SidebarBrand spaceName={name} />
        <span className="shrink-0 text-ink-faint transition-colors group-hover:text-ink group-aria-expanded:text-ink">
          <SelectorIcon />
        </span>
      </button>
      <div
        {...menu.popoverProps}
        {...menu.exitProps}
        id={menuId}
        popover="auto"
        className="popover-panel fixed inset-auto m-0 w-min overflow-hidden rounded-lg border border-line bg-panel shadow-panel"
      >
        <div aria-hidden="true" className="px-3 pt-2.5 pb-1 text-2xs font-semibold text-ink-faint">
          会話スペース
        </div>
        <div
          ref={listRef}
          role="listbox"
          aria-label="会話スペース"
          className="grid scrollbar-thin gap-0.5 overflow-x-hidden overflow-y-auto px-1 pb-1"
        >
          {spaces.map((space, index) => (
            <MenuItem
              key={space.id}
              ref={menu.itemRef(index)}
              role="option"
              tabIndex={-1}
              icon={space.id === selectedId ? <CheckIcon /> : <span />}
              label={space.name}
              selected={space.id === selectedId}
              onClick={() => {
                // 切替の確認ダイアログを一覧の背後に出さない
                menu.closeBySelection();
                if (space.id !== selectedId) onSelect(space.id);
              }}
            />
          ))}
        </div>
        <div className="border-t border-line p-1">
          <MenuItem
            ref={menu.itemRef(spaces.length)}
            tabIndex={-1}
            icon={<GearIcon />}
            label="会話スペースを管理"
            onClick={() => {
              menu.closeBySelection();
              onManage();
            }}
          />
        </div>
      </div>
    </>
  );
}

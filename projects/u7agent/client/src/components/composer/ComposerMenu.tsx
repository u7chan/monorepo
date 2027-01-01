import { Fragment, useCallback, useId, type ReactNode, type RefObject } from "react";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import {
  COMPOSER_MENU_MARGIN,
  composerMenuPlacement,
  type ComposerMenuAction,
  type ComposerMenuKind,
} from "../../lib/composerMenu";
import { ClipIcon, CompactIcon, EraserIcon, PlusIcon, ResetContextIcon, SkillListIcon } from "../icons";
import { MenuItem } from "../MenuItem";

const ICONS: Record<ComposerMenuKind, ReactNode> = {
  attach: <ClipIcon />,
  skills: <SkillListIcon />,
  compact: <CompactIcon />,
  "reset-context": <ResetContextIcon />,
  "clear-history": <EraserIcon />,
};

/** 入力欄の「＋」メニュー (docs/ui-layout.md) */
export function ComposerMenu({
  sections,
  singleColumn,
  anchorRef,
  onSelect,
}: {
  sections: readonly (readonly ComposerMenuAction[])[];
  singleColumn: boolean;
  /** 「＋」の位置。スキル一覧も同じ場所から開くため、親と共有する */
  anchorRef: RefObject<HTMLSpanElement | null>;
  onSelect: (kind: ComposerMenuKind) => void;
}) {
  const menuId = useId();
  const triggerId = `${menuId}-trigger`;
  const place = useCallback(
    ({ popover, viewport }: PopoverPlaceInput) =>
      anchorRef.current === null
        ? null
        : composerMenuPlacement(
            anchorRef.current.getBoundingClientRect(),
            // 入場の transform を含まない寸法で測る
            { width: popover.offsetWidth, height: popover.offsetHeight },
            viewport,
          ),
    [anchorRef],
  );
  const menu = usePopoverShell(place, COMPOSER_MENU_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
  });
  const order = sections.flat().map((action) => action.kind);

  return (
    <span ref={anchorRef} className="grid shrink-0">
      <button
        type="button"
        {...menu.triggerProps}
        id={triggerId}
        aria-haspopup="menu"
        aria-label="追加と会話の操作"
        title="追加と会話の操作"
        popoverTarget={menuId}
        popoverTargetAction="toggle"
        className={cn(
          "grid cursor-pointer place-items-center rounded-full transition-colors",
          singleColumn ? "size-9" : "size-8",
          menu.isOpen ? "bg-accent-wash text-accent-text" : "text-ink-muted hover:bg-ink/6 hover:text-ink",
        )}
      >
        <span
          className={cn(
            "grid transition-transform duration-150 ease-out motion-reduce:transition-none",
            menu.isOpen && "rotate-45",
          )}
        >
          <PlusIcon />
        </span>
      </button>
      <div
        {...menu.popoverProps}
        {...menu.exitProps}
        id={menuId}
        popover="auto"
        role="menu"
        aria-labelledby={triggerId}
        className="popover-panel fixed inset-auto m-0 w-80 scrollbar-thin overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-panel singleColumn:p-2"
      >
        {sections.map((actions, index) => (
          <Fragment key={actions[0]?.kind}>
            {index > 0 ? <div role="separator" className="mx-1 my-1 h-px bg-line" /> : null}
            {actions.map((action) => (
              <MenuItem
                key={action.kind}
                ref={menu.itemRef(order.indexOf(action.kind))}
                role="menuitem"
                tabIndex={-1}
                icon={ICONS[action.kind]}
                label={action.label}
                description={action.description}
                descriptionKind={action.descriptionKind}
                wrapDescription
                danger={action.danger}
                disabled={action.disabled === true}
                onClick={() => {
                  // ファイル選択は押下と同じ同期処理で開く。遅らせると iOS Safari がブロックする
                  menu.closeBySelection();
                  onSelect(action.kind);
                }}
              />
            ))}
          </Fragment>
        ))}
      </div>
    </span>
  );
}

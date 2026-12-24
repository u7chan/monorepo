import { LogoStarIcon } from "../icons";

/** サイドバー先頭の印と名前。スペース名があるときはそちらを主役にし、製品名は上の小さい行へ退く */
export function SidebarBrand({ spaceName }: { spaceName?: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-accent/25 bg-accent-wash text-accent-strong">
        <LogoStarIcon />
      </span>
      <span className="grid min-w-0 flex-1">
        {spaceName === undefined ? null : <span className="truncate text-2xs leading-4 text-ink-faint">u7agent</span>}
        <span className="truncate text-sm leading-5 font-semibold text-ink-strong">{spaceName ?? "u7agent"}</span>
      </span>
    </span>
  );
}

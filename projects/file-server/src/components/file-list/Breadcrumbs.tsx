import { buildBrowseHref } from "../fileUrls"
import { breadcrumbLinkClassName } from "../uiStyles"
import type { BrowseCrumb } from "./types"

interface BreadcrumbsProps {
  breadcrumbs: BrowseCrumb[]
}

function buildBreadcrumbs(breadcrumbs: BrowseCrumb[]) {
  return breadcrumbs.map((crumb, idx) => {
    const isLast = idx === breadcrumbs.length - 1
    const href = buildBrowseHref(crumb.path)
    const hxGet = `/browse?path=${encodeURIComponent(crumb.path)}`

    return (
      <span
        key={`${crumb.label}:${crumb.path}`}
        className="flex min-w-0 items-center"
      >
        {idx > 0 && <span className="text-slate-300">/</span>}
        <a
          href={href}
          hx-get={hxGet}
          hx-target="#file-list-container"
          hx-swap="outerHTML"
          hx-push-url={href}
          aria-current={isLast ? "page" : undefined}
          className={
            isLast
              ? "break-all px-1 font-semibold text-slate-900"
              : breadcrumbLinkClassName
          }
        >
          {crumb.label}
        </a>
      </span>
    )
  })
}

export function Breadcrumbs({ breadcrumbs }: BreadcrumbsProps) {
  return (
    <nav
      aria-label="Breadcrumb"
      className="-ml-1 flex min-w-0 flex-wrap items-center gap-y-1 text-base"
    >
      {buildBreadcrumbs(breadcrumbs)}
    </nav>
  )
}

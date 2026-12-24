import type { ComponentChildren } from "preact"

const PATHS = {
  brand: (
    <>
      <circle cx="4.5" cy="12" r="2" />
      <path d="M6.5 12H20M9 12c4 0 3-6.5 7-6.5h4M9 12c4 0 3 6.5 7 6.5h4" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4 17 5-4.5 3.5 3L16 12l4.5 4" />
    </>
  ),
  speech: <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3" />,
  bgm: (
    <>
      <circle cx="6.5" cy="17.5" r="2.5" />
      <circle cx="16.5" cy="15.5" r="2.5" />
      <path d="M9 17.5V6l10-2v11.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4L3.5 9.5M4 13a8 8 0 0 0 14.3 4l2.2-2.5" />
      <path d="M3.5 4.5v5h5M20.5 19.5v-5h-5" />
    </>
  ),
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" />
      <path d="M3.5 3.5v5h5M12 7.5V12l3 2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </>
  ),
  play: <path d="M8 5.5v13L18.5 12Z" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5M12 16h.01" />
    </>
  ),
} satisfies Record<string, ComponentChildren>

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}

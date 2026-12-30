import type { Child } from 'hono/jsx'

function LineIcon({ children }: { children: Child }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export function PlayIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <path d="M3 1.6v10.8a.6.6 0 0 0 .9.5l8.7-5.4a.6.6 0 0 0 0-1L3.9 1.1a.6.6 0 0 0-.9.5Z" />
    </svg>
  )
}

export function StopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <rect x="2" y="2" width="10" height="10" rx="1.6" />
    </svg>
  )
}

export function PlusIcon() {
  return (
    <LineIcon>
      <path d="M8 3v10M3 8h10" />
    </LineIcon>
  )
}

export function ImportIcon() {
  return (
    <LineIcon>
      <path d="M8 2v8M5 7l3 3 3-3M2.5 11v2.5h11V11" />
    </LineIcon>
  )
}

export function AlertIcon() {
  return (
    <LineIcon>
      <path d="M8 2.2 14.4 13.3H1.6ZM8 6.4v3.2M8 11.4v.1" />
    </LineIcon>
  )
}

export function BackIcon() {
  return (
    <LineIcon>
      <path d="M10 3 5 8l5 5" />
    </LineIcon>
  )
}

export function ChevronIcon() {
  return (
    <LineIcon>
      <path d="m4 6 4 4 4-4" />
    </LineIcon>
  )
}

export function EyeIcon() {
  return (
    <LineIcon>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </LineIcon>
  )
}

export function KeyIcon() {
  return (
    <LineIcon>
      <circle cx="5" cy="11" r="3" />
      <path d="M7.2 8.8 13.5 2.5M10.5 5.5l2.3 2.3" />
    </LineIcon>
  )
}

export function PencilIcon() {
  return (
    <LineIcon>
      <path d="M10.8 2.7l2.5 2.5L5.5 13l-3.2.7.7-3.2ZM9 4.5 11.5 7" />
    </LineIcon>
  )
}

export function GripIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {[3, 8, 13].flatMap((y) =>
        [5, 11].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" />),
      )}
    </svg>
  )
}

export function TrashIcon() {
  return (
    <LineIcon>
      <path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7.2v3.6M9.3 7.2v3.6" />
    </LineIcon>
  )
}

export function LogoutIcon() {
  return (
    <LineIcon>
      <path d="M6.5 2.5h-4v11h4M6.5 8h7M10.8 5.2 13.6 8l-2.8 2.8" />
    </LineIcon>
  )
}

export function CloseIcon() {
  return (
    <LineIcon>
      <path d="m4 4 8 8M12 4l-8 8" />
    </LineIcon>
  )
}

export function CheckIcon() {
  return (
    <LineIcon>
      <path class="check" pathLength="1" d="m3.8 8.4 2.8 2.8 5.6-6.2" />
    </LineIcon>
  )
}

export function CopyIcon() {
  return (
    <LineIcon>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" />
      <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
    </LineIcon>
  )
}

export function DownloadIcon() {
  return (
    <LineIcon>
      <path d="M8 2.5v7.5M4.8 7 8 10.2 11.2 7M2.5 13.5h11" />
    </LineIcon>
  )
}

export function DoneIcon() {
  return (
    <LineIcon>
      <circle cx="8" cy="8" r="6.2" />
      <path d="m5.2 8.2 2 2 3.6-4" />
    </LineIcon>
  )
}

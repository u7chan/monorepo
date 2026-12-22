/**
 * Button vocabulary. Keep base, tone and size separate so call sites compose
 * them without stacking conflicting utilities (e.g. `px-4` on top of `px-6`).
 */

export const buttonBaseClassName =
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg font-medium transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"

const primaryToneClassName =
  "bg-indigo-600 text-white not-disabled:hover:bg-indigo-700"

export const secondaryToneClassName =
  "bg-white text-slate-700 ring-1 ring-slate-300 not-disabled:hover:bg-slate-50 not-disabled:hover:text-slate-900"

const ghostToneClassName =
  "text-slate-600 not-disabled:hover:bg-slate-100 not-disabled:hover:text-slate-900"

const dangerToneClassName =
  "text-slate-500 not-disabled:hover:bg-red-50 not-disabled:hover:text-red-600"

const mdSizeClassName = "px-4 py-2 text-sm"

export const smSizeClassName = "px-3 py-1.5 text-sm"

/** Icon-only control. Uses the `sm` height so square buttons sit flush with
 * `compact*ButtonClassName` in the same toolbar. */
const iconSizeClassName = "h-8 w-8 p-0"

export const primaryButtonClassName = `${buttonBaseClassName} ${primaryToneClassName} ${mdSizeClassName}`

export const secondaryButtonClassName = `${buttonBaseClassName} ${secondaryToneClassName} ${mdSizeClassName}`

export const dismissButtonClassName = `${buttonBaseClassName} ${ghostToneClassName} ${mdSizeClassName}`

export const compactSecondaryButtonClassName = `${buttonBaseClassName} ${secondaryToneClassName} ${smSizeClassName}`

export const compactDangerButtonClassName = `${buttonBaseClassName} ${dangerToneClassName} ${smSizeClassName}`

export const secondaryIconButtonClassName = `${buttonBaseClassName} ${secondaryToneClassName} ${iconSizeClassName}`

export const dismissIconButtonClassName = `${buttonBaseClassName} ${ghostToneClassName} ${iconSizeClassName}`

/** Row tones sit on a `hover:bg-slate-100` row, so their own hover has to be one
 * step darker than the ghost and danger tones to stay visible. */
const rowToneClassName =
  "text-slate-500 not-disabled:hover:bg-slate-200 not-disabled:hover:text-slate-900 aria-expanded:bg-indigo-50 aria-expanded:text-indigo-700 aria-expanded:not-disabled:hover:bg-indigo-100"

const rowDangerToneClassName =
  "text-slate-500 not-disabled:hover:bg-red-100 not-disabled:hover:text-red-600"

/** Labelled and touch-sized inside the expanded strip, icon-only from `md`. */
const rowActionSizeClassName =
  "h-10 flex-1 px-3 text-sm md:h-8 md:w-8 md:flex-none md:p-0"

/** Always-visible row control (download, more): touch-sized below `md`. */
export const rowIconButtonClassName = `${buttonBaseClassName} ${rowToneClassName} h-10 w-10 shrink-0 p-0 md:h-8 md:w-8`

export const rowActionButtonClassName = `${buttonBaseClassName} ${rowToneClassName} ${rowActionSizeClassName}`

export const rowDangerActionButtonClassName = `${buttonBaseClassName} ${rowDangerToneClassName} ${rowActionSizeClassName}`

/** Toolbar toggle; state is driven by `aria-pressed` rather than class juggling. */
export const toggleButtonIdleClassName = `${buttonBaseClassName} ${secondaryToneClassName} ${smSizeClassName} w-full min-w-0 whitespace-nowrap sm:w-auto aria-pressed:bg-indigo-50 aria-pressed:text-indigo-700 aria-pressed:ring-indigo-300 aria-pressed:not-disabled:hover:bg-indigo-100`

import type { PageMove, PageOperation, Target } from './types'

export function describeTarget(target: Target): string {
  switch (target.by) {
    case 'label':
      return `「${target.label}」`
    case 'role':
      return target.name ? `「${target.name}」` : target.role
    case 'text':
      return `「${target.text}」`
    case 'css':
      return target.css
  }
}

export function describeAction(action: PageOperation | PageMove): string {
  if (action.kind === 'goto') return `${action.url} を開く`
  const place = describeTarget(action.target)
  if (action.kind === 'click') return `${place}を押す`
  return 'credential' in action
    ? `${place}にシークレット「${action.credential}」を入力する`
    : `${place}に「${action.text}」と入力する`
}

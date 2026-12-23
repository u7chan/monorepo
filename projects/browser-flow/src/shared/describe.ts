import type { PageAction, Target } from './types'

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

export function describeAction(action: PageAction): string {
  const place = describeTarget(action.target)
  return action.kind === 'click' ? `${place}を押す` : `${place}に「${action.text}」と入力する`
}

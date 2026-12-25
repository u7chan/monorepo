export type Block = { raw: string } & (
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'rule' }
  | { type: 'paragraph'; text: string }
)

export type Inline =
  | string
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }

type Unplaced<T> = T extends unknown ? Omit<T, 'raw'> : never

const FENCE = /^```/
const HEADING = /^(#{1,6})\s+(.*)$/
const RULE = /^(?:-{3,}|\*{3,})\s*$/
const BULLET = /^[-*]\s+(.*)$/
const NUMBERED = /^(\d+)\.\s+(.*)$/
const QUOTE = /^>\s?(.*)$/
const TABLE_ROW = /^\|.*\|\s*$/
const TABLE_DIVIDER = /^\|[\s:|-]+\|\s*$/
const BLOCK_STARTS = [FENCE, HEADING, RULE, BULLET, NUMBERED, QUOTE, TABLE_ROW]

const splitRow = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim())

export const parseBlocks = (source: string): Block[] => {
  const lines = source.split('\n')
  const blocks: Block[] = []
  let next = 0

  const takeWhile = (pattern: RegExp) => {
    const start = next
    while (next < lines.length && pattern.test(lines[next])) next++
    return lines.slice(start, next)
  }

  while (next < lines.length) {
    const start = next
    const line = lines[start]
    const add = (block: Unplaced<Block>) => blocks.push({ ...block, raw: lines.slice(start, next).join('\n') })
    const heading = HEADING.exec(line)
    const numbered = NUMBERED.exec(line)

    if (!line.trim()) {
      next++
    } else if (FENCE.test(line)) {
      next++
      const body: string[] = []
      while (next < lines.length && !FENCE.test(lines[next])) body.push(lines[next++])
      if (next < lines.length) next++
      add({ type: 'code', text: body.join('\n') })
    } else if (heading) {
      next++
      add({ type: 'heading', level: heading[1].length, text: heading[2] })
    } else if (RULE.test(line)) {
      next++
      add({ type: 'rule' })
    } else if (numbered || BULLET.test(line)) {
      const pattern = numbered ? NUMBERED : BULLET
      const items = takeWhile(pattern).map((item) => pattern.exec(item)!.at(-1)!)
      add({ type: 'list', ordered: Boolean(numbered), start: Number(numbered?.[1] ?? 1), items })
    } else if (QUOTE.test(line)) {
      const quoted = takeWhile(QUOTE).map((item) => QUOTE.exec(item)![1])
      add({ type: 'quote', text: quoted.join('\n') })
    } else if (TABLE_ROW.test(line) && TABLE_DIVIDER.test(lines[start + 1] ?? '')) {
      const [header, , ...rows] = takeWhile(TABLE_ROW).map(splitRow)
      add({ type: 'table', header, rows })
    } else {
      next++
      while (next < lines.length && lines[next].trim() && !BLOCK_STARTS.some((pattern) => pattern.test(lines[next])))
        next++
      add({ type: 'paragraph', text: lines.slice(start, next).join('\n') })
    }
  }

  return blocks
}

const INLINE = /`([^`]+)`|\*\*([\s\S]+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]]+)\]\(([^()\s]+)\)/
// 危険なスキームの除外リストにしない: 漏れがあると返答の本文からスクリプトを実行できてしまう
const SAFE_HREF = /^https?:\/\//i

export const parseInline = (text: string): Inline[] => {
  const nodes: Inline[] = []
  let rest = text

  for (let match = INLINE.exec(rest); match; match = INLINE.exec(rest)) {
    const [matched, code, strong, em, label, href] = match
    if (match.index > 0) nodes.push(rest.slice(0, match.index))
    if (code !== undefined) nodes.push({ type: 'code', text: code })
    else if (strong !== undefined) nodes.push({ type: 'strong', children: parseInline(strong) })
    else if (em !== undefined) nodes.push({ type: 'em', children: parseInline(em) })
    else if (SAFE_HREF.test(href)) nodes.push({ type: 'link', href, children: parseInline(label) })
    else nodes.push(matched)
    rest = rest.slice(match.index + matched.length)
  }

  if (rest) nodes.push(rest)
  return nodes
}

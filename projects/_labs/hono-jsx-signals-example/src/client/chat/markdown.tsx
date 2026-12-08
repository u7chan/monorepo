/** @jsxImportSource hono/jsx/dom */
import type { Child } from 'hono/jsx'
import { memo } from 'hono/jsx/dom'
import { componentRuns } from '../component-runs'
import { type Block, type Inline, parseBlocks, parseInline } from './parse-markdown'

const renderInline = (nodes: Inline[]): Child[] =>
  nodes.map((node, index) => {
    if (typeof node === 'string') return node
    if (node.type === 'code') return <code key={index}>{node.text}</code>
    if (node.type === 'link')
      return (
        <a key={index} href={node.href} target="_blank" rel="noreferrer">
          {renderInline(node.children)}
        </a>
      )
    const Emphasis = node.type
    return <Emphasis key={index}>{renderInline(node.children)}</Emphasis>
  })

const inline = (text: string) => renderInline(parseInline(text))

const BlockView = ({ block }: { block: Block }) => {
  componentRuns.count++
  switch (block.type) {
    case 'heading': {
      const Heading = `h${block.level}` as 'h1'
      return <Heading>{inline(block.text)}</Heading>
    }
    case 'code':
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      )
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{inline(item)}</li>)
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>
    }
    case 'quote':
      return <blockquote>{inline(block.text)}</blockquote>
    case 'table':
      return (
        <table>
          <thead>
            <tr>
              {block.header.map((cell, index) => (
                <th key={index}>{inline(cell)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, index) => (
                  <td key={index}>{inline(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'rule':
      return <hr />
    case 'paragraph':
      return <p>{inline(block.text)}</p>
  }
}

// props の参照で比べない: block は解析のたびに作り直すので、書き終えた部分まで再描画される
const MemoBlockView = memo(BlockView, (previous, next) => previous.block.raw === next.block.raw)

export const Markdown = ({ source }: { source: string }) => {
  componentRuns.count++
  return (
    <>
      {parseBlocks(source).map((block, index) => (
        <MemoBlockView key={index} block={block} />
      ))}
    </>
  )
}

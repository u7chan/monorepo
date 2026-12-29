import { useLayoutEffect, useState } from 'hono/jsx/dom'
import './elapsed.css'
import { formatElapsed } from './format-elapsed'

export function Elapsed({ since }: { since: number }) {
  const [text, setText] = useState(formatElapsed(Date.now() - since))
  // useEffect にしない: 次の描画まで動かず、裏のタブで先に外れると、タイマーが止まらず表示が戻る
  useLayoutEffect(() => {
    const show = () => setText(formatElapsed(Date.now() - since))
    show()
    // 1 秒間隔にしない: 間隔のずれが積もると、表示が 1 秒飛ぶ
    const timer = setInterval(show, 200)
    return () => clearInterval(timer)
  }, [since])
  // 読み上げない: 周りが role="status" なので、1 秒ごとに読まれてしまう
  return (
    <span class="elapsed" aria-hidden="true">
      {text}
    </span>
  )
}

const maxLength = 2000
const fence = "```"

/** Discord の文字数制限に合わせて分ける。コードブロックの途中で切れたら、次の先頭で開き直す */
export function split(text: string, limit = maxLength): string[] {
  const parts: string[] = []
  let rest = text.trim()
  let opening = ""
  while (rest) {
    const room = limit - opening.length - fence.length - 1
    if (opening.length + rest.length <= limit) {
      parts.push(opening + rest)
      break
    }
    const newline = rest.lastIndexOf("\n", room)
    let end = newline > room / 2 ? newline : room
    if (/[\uD800-\uDBFF]/.test(rest[end - 1] ?? "")) end -= 1
    const chunk = opening + rest.slice(0, end)
    rest = rest.slice(end).replace(/^\n/, "")
    const fences = chunk.match(/^```.*$/gm) ?? []
    const open = fences.length % 2 === 1
    parts.push(open ? `${chunk}\n${fence}` : chunk)
    const language = fences.at(-1)?.slice(fence.length).trim() ?? ""
    opening = open
      ? `${fence}${/^\w{1,20}$/.test(language) ? language : ""}\n`
      : ""
  }
  return parts
}

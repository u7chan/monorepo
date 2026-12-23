export async function copyText(text: string, source: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // clipboard だけに頼らない: HTTP で開いた画面には navigator.clipboard がない
    getSelection()?.selectAllChildren(source)
    return copySelectionAs(text)
  }
}

function copySelectionAs(text: string): boolean {
  // 選択した文字のままにしない: 改行しない空白が普通の空白に変わり、文字の色も付いてくる
  const replace = (event: ClipboardEvent) => {
    event.preventDefault()
    event.clipboardData?.setData('text/plain', text)
  }
  document.addEventListener('copy', replace)
  try {
    return document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', replace)
  }
}

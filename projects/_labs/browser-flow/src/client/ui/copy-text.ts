export async function copyText(text: string, source: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // clipboard だけに頼らない: HTTP で開いた画面には navigator.clipboard がない
    getSelection()?.selectAllChildren(source)
    return document.execCommand('copy')
  }
}

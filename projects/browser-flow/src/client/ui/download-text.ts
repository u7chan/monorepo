export function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // すぐには消さない: 保存が始まる前に消すと、失敗するブラウザーがある
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

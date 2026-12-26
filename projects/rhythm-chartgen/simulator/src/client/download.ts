type SavePicker = (options: {
  suggestedName: string
  types: { accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>

export type SaveResult = "saved" | "cancelled" | "unknown"

/** 書き込みの完了を確かめられない保存方法では "unknown" を返す。 */
export async function saveJson(
  name: string,
  data: unknown,
): Promise<SaveResult> {
  const text = JSON.stringify(data, null, 2) + "\n"
  const { showSaveFilePicker } = window as { showSaveFilePicker?: SavePicker }
  if (!showSaveFilePicker) {
    download(name, text)
    return "unknown"
  }
  let handle: FileSystemFileHandle
  try {
    handle = await showSaveFilePicker.call(window, {
      suggestedName: name,
      types: [{ accept: { "application/json": [".json"] } }],
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      return "cancelled"
    throw error
  }
  const file = await handle.createWritable()
  await file.write(text)
  await file.close()
  return "saved"
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" }),
  )
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  // すぐ破棄すると、ダウンロードが始まる前に URL が無効になるブラウザがある
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** `<a download>` で保存を始める。応答の失敗は画面に出せないため、呼び出し前に見積り (check) で拒否理由を確かめる */
export function startDownload(url: string, name: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  link.click();
}

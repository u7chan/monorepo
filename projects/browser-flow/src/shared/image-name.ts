export function imageName(src: string): string {
  const url = URL.parse(src)
  if (!url || !/^https?:$/.test(url.protocol)) return ''
  const file = url.pathname
    .split('/')
    .at(-1)!
    .replace(/\.[^.]+$/, '')
  try {
    return decodeURIComponent(file)
  } catch {
    return file
  }
}

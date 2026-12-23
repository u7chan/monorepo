export function normalizePageUrl(url: string): string {
  const page = URL.parse(url)
  return page ? page.origin + page.pathname + page.search + page.hash : url
}

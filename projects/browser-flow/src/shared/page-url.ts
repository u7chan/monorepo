export function normalizePageUrl(url: string): string {
  const page = URL.parse(url)
  return page ? page.origin + page.pathname + page.search + page.hash : url
}

export const isPageUrl = (url: string): boolean => /^https?:$/.test(URL.parse(url)?.protocol ?? '')

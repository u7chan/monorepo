export type Secrets = Record<string, string | undefined>

export function maskSecrets(text: string, values: string[]): string {
  return values
    .flatMap((value) => [value, encodeURIComponent(value)])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((masked, value) => masked.replaceAll(value, '***'), text)
}

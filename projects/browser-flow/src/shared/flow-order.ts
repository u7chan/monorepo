export function arrange<T extends { id: string }>(flows: T[], ids: string[]): T[] {
  const places = new Map(ids.map((id, index) => [id, index]))
  const place = ({ id }: T) => places.get(id) ?? ids.length
  return flows.toSorted((a, b) => place(a) - place(b))
}

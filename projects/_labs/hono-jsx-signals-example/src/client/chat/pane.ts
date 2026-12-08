export type Seed = { id: number; role: 'user' | 'assistant'; text: string }

export type PaneHandle = {
  reset: (messages: Seed[]) => void
  add: (messages: Seed[]) => void
  append: (chunk: string) => void
}

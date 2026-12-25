import { computed, signal } from 'hono/jsx/signal'

export const Counter = () => {
  const count = signal(0)
  const doubled = computed(() => count.value * 2)

  // {count.value} にしない: 描画中に読むと、値が変わるたびにコンポーネント全体が再描画される
  return (
    <>
      <h1>Counter</h1>
      <p>
        count: <output id="count">{count}</output>
      </p>
      <p>
        doubled: <output id="doubled">{doubled}</output>
      </p>
      <button type="button" onClick={() => count.value--}>
        -1
      </button>
      <button type="button" onClick={() => count.value++}>
        +1
      </button>
      <button type="button" onClick={() => (count.value = 0)}>
        reset
      </button>
    </>
  )
}

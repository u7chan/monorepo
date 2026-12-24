import './choices.css'

export type Choice = { label: string; isChosen: boolean; choose: () => void }

export function Choices({ label, choices }: { label: string; choices: Choice[] }) {
  return (
    <div class="choices" role="group" aria-label={label}>
      {choices.map(({ label, isChosen, choose }) => (
        <button
          key={label}
          type="button"
          aria-pressed={String(isChosen)}
          onClick={() => !isChosen && choose()}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

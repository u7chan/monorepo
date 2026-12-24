import './choices.css'

export type Choice = { label: string; isChosen: boolean; disabled?: boolean; choose: () => void }

export function Choices({ label, choices }: { label: string; choices: Choice[] }) {
  const at = choices.findIndex(({ isChosen }) => isChosen)
  return (
    <div
      class="choices"
      role="group"
      aria-label={label}
      style={{ '--count': String(choices.length), '--at': String(at) }}
    >
      {choices.map(({ label, isChosen, disabled, choose }) => (
        <button
          key={label}
          type="button"
          disabled={disabled}
          aria-pressed={String(isChosen)}
          onClick={() => !isChosen && choose()}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

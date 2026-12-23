type VoiceInputProps = {
  id: string
  voices: string[]
  voice?: string
  emptyLabel: string
  disabled: boolean
  onChange: (voice?: string) => void
}

export function VoiceInput({
  id,
  voices,
  voice,
  emptyLabel,
  disabled,
  onChange,
}: VoiceInputProps) {
  if (voices.length === 0) {
    return (
      <input
        id={id}
        class="input"
        value={voice ?? ""}
        disabled={disabled}
        placeholder={emptyLabel}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => onChange(event.currentTarget.value || undefined)}
      />
    )
  }

  const listed = voice && !voices.includes(voice) ? [voice, ...voices] : voices
  return (
    <select
      id={id}
      class="input"
      value={voice ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value || undefined)}
    >
      <option value="">{emptyLabel}</option>
      {listed.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  )
}

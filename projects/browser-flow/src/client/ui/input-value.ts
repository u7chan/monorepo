export const inputValue = (event: Event): string =>
  (event.currentTarget as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value

export const isInputChecked = (event: Event): boolean =>
  (event.currentTarget as HTMLInputElement).checked

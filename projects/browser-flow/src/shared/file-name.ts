export const jsonFileName = (name: string): string =>
  `${name.replace(/[\\/:*?"<>|\p{C}]/gu, '_')}.json`

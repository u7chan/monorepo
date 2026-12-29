import { jsonFileName } from '../../shared/file-name'

const pad = (value: number) => String(value).padStart(2, '0')

export function valuesFileName(flowName: string, takenAt: string): string {
  const at = new Date(takenAt)
  const day = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  return jsonFileName(`${flowName.trim() || 'フロー'}-${day}-${time}`)
}

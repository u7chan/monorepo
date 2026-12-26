export class InputError extends Error {
  override readonly name = "InputError"
}

export type Check = (value: unknown, path: string) => void

type NumberLimits = { min?: number; max?: number; above?: number }

function fail(path: string, expected: string): never {
  throw new InputError(`${path}: ${expected}`)
}

export const text: Check = (value, path) => {
  if (typeof value !== "string" || value === "") {
    fail(path, "空でない文字列を指定してください")
  }
}

export const number =
  ({ min = -Infinity, max = Infinity, above = -Infinity }: NumberLimits = {}) =>
  (value: unknown, path: string) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      fail(path, "数値を指定してください")
    }
    if (value < min || value > max || value <= above) {
      fail(path, `範囲外の値です（${value}）`)
    }
  }

export const integer =
  (limits: NumberLimits = {}): Check =>
  (value, path) => {
    number(limits)(value, path)
    if (!Number.isInteger(value)) fail(path, "整数を指定してください")
  }

export const oneOf =
  (...allowed: readonly unknown[]): Check =>
  (value, path) => {
    if (!allowed.includes(value)) {
      fail(path, `${allowed.join(" / ")} のどれかを指定してください`)
    }
  }

export const optional =
  (check: Check): Check =>
  (value, path) => {
    if (value !== undefined) check(value, path)
  }

export const array =
  (item: Check, min = 0): Check =>
  (value, path) => {
    if (!Array.isArray(value)) fail(path, "配列を指定してください")
    if (value.length < min) fail(path, `${min} 個以上の要素が必要です`)
    value.forEach((entry, index) => item(entry, `${path}[${index}]`))
  }

export const pair =
  (item: Check): Check =>
  (value, path) => {
    array(item)(value, path)
    if ((value as unknown[]).length !== 2) {
      fail(path, "2 つの値を指定してください")
    }
  }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export const object =
  (fields: Record<string, Check>, { exact = false } = {}): Check =>
  (value, path) => {
    if (!isRecord(value)) fail(path, "オブジェクトを指定してください")
    for (const [name, check] of Object.entries(fields)) {
      check(value[name], `${path}.${name}`)
    }
    if (!exact) return
    const unknown = Object.keys(value).find((name) => !(name in fields))
    if (unknown !== undefined) fail(path, `知らない項目です（${unknown}）`)
  }

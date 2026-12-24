export function createLatest() {
  let latest = 0

  return async <T>(
    request: Promise<T>,
    onSuccess: (value: T) => void,
    onError: (error: unknown) => void,
  ) => {
    latest += 1
    const id = latest
    try {
      const value = await request
      if (id === latest) onSuccess(value)
    } catch (error) {
      if (id === latest) onError(error)
    }
  }
}

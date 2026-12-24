import { useState } from "preact/hooks";
import { ApiError, describeError } from "./api";

export function useAction(onUnauthorized: (error: unknown) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);

    try {
      await action();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        onUnauthorized(cause);
      } else {
        setError(describeError(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, run };
}

import type {
  CommandResult,
  Reason,
  SessionKey,
} from "../controller/controller"

export class ControllerError extends Error {
  constructor(
    readonly status: number,
    readonly reason: Reason | string,
  ) {
    super(`agent-sandbox-controller: ${status} ${reason}`)
  }
}

export interface SandboxClient {
  create(key: SessionKey, signal?: AbortSignal): Promise<{ created: boolean }>
  exec(
    key: SessionKey,
    command: string,
    signal?: AbortSignal,
  ): Promise<CommandResult>
}

export class ControllerClient implements SandboxClient {
  constructor(
    private readonly socket: string,
    private readonly token: string,
  ) {}

  create(key: SessionKey, signal?: AbortSignal) {
    return this.call<{ created: boolean }>("/create", key, {}, signal)
  }

  exec(key: SessionKey, command: string, signal?: AbortSignal) {
    return this.call<CommandResult>("/exec", key, { command }, signal)
  }

  private async call<T>(
    path: string,
    key: SessionKey,
    extra: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await fetch(`http://controller${path}`, {
      unix: this.socket,
      method: "POST",
      headers: { authorization: `Bearer ${this.token}` },
      body: JSON.stringify({
        user_id: key.userId,
        session_id: key.sessionId,
        ...extra,
      }),
      signal,
    })
    const body = (await response.json()) as T & { error?: string }
    if (!response.ok)
      throw new ControllerError(response.status, body.error ?? "unknown")
    return body
  }
}

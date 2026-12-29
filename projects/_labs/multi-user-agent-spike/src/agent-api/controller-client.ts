import type {
  CommandResult,
  Created,
  Reason,
  SessionKey,
  Status,
} from "../controller/controller"

export class ControllerError extends Error {
  constructor(
    readonly status: number,
    readonly reason: Reason | string,
    readonly retryAfterMs?: number,
  ) {
    super(`agent-sandbox-controller: ${status} ${reason}`)
  }
}

export interface SandboxClient {
  create(key: SessionKey, signal?: AbortSignal): Promise<Created>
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
    return this.call<Created>("/create", key, {}, signal)
  }

  exec(key: SessionKey, command: string, signal?: AbortSignal) {
    return this.call<CommandResult>("/exec", key, { command }, signal)
  }

  status(userId: string, sessionId?: string) {
    return this.call<Status>("/status", { userId, sessionId })
  }

  private async call<T>(
    path: string,
    key: { userId: string; sessionId?: string },
    extra: Record<string, unknown> = {},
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
    const body = (await response.json()) as T & {
      error?: string
      retryAfterMs?: number
    }
    if (!response.ok)
      throw new ControllerError(
        response.status,
        body.error ?? "unknown",
        body.retryAfterMs,
      )
    return body
  }
}

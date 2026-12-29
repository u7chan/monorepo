import { Database } from "bun:sqlite"

export type SandboxState = "creating" | "ready" | "removing"

export type Sandbox = {
  sessionId: string
  userId: string
  container: string
  state: SandboxState
  usedAt: number
  expiresAt: number
  /** 使い続けていても、この時刻にコンテナ自体が終了する */
  diesAt: number
}

const columns =
  "session_id AS sessionId, user_id AS userId, container, state, used_at AS usedAt, expires_at AS expiresAt, dies_at AS diesAt"

export class Store {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        UNIQUE (session_id, user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sandboxes (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        container TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('creating', 'ready', 'removing')),
        used_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        dies_at INTEGER NOT NULL,
        FOREIGN KEY (session_id, user_id) REFERENCES sessions (session_id, user_id)
      ) STRICT;
    `)
  }

  transaction<T>(run: () => T): T {
    return this.db.transaction(run).immediate()
  }

  owner(sessionId: string) {
    return this.db
      .query<{ userId: string }, [string]>(
        "SELECT user_id AS userId FROM sessions WHERE session_id = ?",
      )
      .get(sessionId)?.userId
  }

  claim(sessionId: string, userId: string) {
    this.db
      .query("INSERT INTO sessions (session_id, user_id) VALUES (?, ?)")
      .run(sessionId, userId)
  }

  sandbox(sessionId: string) {
    return this.db
      .query<Sandbox, [string]>(
        `SELECT ${columns} FROM sandboxes WHERE session_id = ?`,
      )
      .get(sessionId)
  }

  sandboxes() {
    return this.db.query<Sandbox, []>(`SELECT ${columns} FROM sandboxes`).all()
  }

  insert(sandbox: Sandbox) {
    this.db
      .query(
        "INSERT INTO sandboxes (session_id, user_id, container, state, used_at, expires_at, dies_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        sandbox.sessionId,
        sandbox.userId,
        sandbox.container,
        sandbox.state,
        sandbox.usedAt,
        sandbox.expiresAt,
        sandbox.diesAt,
      )
  }

  setState(container: string, state: SandboxState) {
    this.db
      .query("UPDATE sandboxes SET state = ? WHERE container = ?")
      .run(state, container)
  }

  touch(container: string, usedAt: number, expiresAt: number) {
    this.db
      .query("UPDATE sandboxes SET used_at = ? WHERE container = ?")
      .run(usedAt, container)
    this.setExpiry(container, expiresAt)
  }

  setExpiry(container: string, expiresAt: number) {
    this.db
      .query(
        "UPDATE sandboxes SET expires_at = MIN(?, dies_at) WHERE container = ?",
      )
      .run(expiresAt, container)
  }

  delete(container: string) {
    this.db.query("DELETE FROM sandboxes WHERE container = ?").run(container)
  }

  close() {
    this.db.close()
  }
}

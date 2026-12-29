import { Database } from "bun:sqlite"
import type { AgentMessage } from "@earendil-works/pi-agent-core"
import type { SessionKey } from "../controller/controller"
import type { AgentDefinition } from "./agent-definition"

export class SessionStore {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        agent TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions (session_id),
        message TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS messages_by_session ON messages (session_id, id);
    `)
  }

  /** session がなければ作る。他の user のものなら null */
  open(key: SessionKey, agent: AgentDefinition): AgentDefinition | null {
    this.db
      .query(
        "INSERT INTO sessions (session_id, user_id, agent) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .run(key.sessionId, key.userId, JSON.stringify(agent))
    const row = this.db
      .query<{ agent: string }, [string, string]>(
        "SELECT agent FROM sessions WHERE session_id = ? AND user_id = ?",
      )
      .get(key.sessionId, key.userId)
    return row && (JSON.parse(row.agent) as AgentDefinition)
  }

  messages(key: SessionKey): AgentMessage[] {
    return this.db
      .query<{ message: string }, [string, string]>(
        `SELECT message FROM messages JOIN sessions USING (session_id)
         WHERE session_id = ? AND user_id = ? ORDER BY id`,
      )
      .all(key.sessionId, key.userId)
      .map((row) => JSON.parse(row.message) as AgentMessage)
  }

  append(key: SessionKey, messages: AgentMessage[]) {
    const insert = this.db.query(
      `INSERT INTO messages (session_id, message)
       SELECT session_id, ? FROM sessions WHERE session_id = ? AND user_id = ?`,
    )
    this.db.transaction(() => {
      for (const message of messages) {
        const { changes } = insert.run(
          JSON.stringify(message),
          key.sessionId,
          key.userId,
        )
        if (changes !== 1) throw new Error("session is not owned by the user")
      }
    })()
  }
}

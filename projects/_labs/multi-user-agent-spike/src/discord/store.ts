import { Database } from "bun:sqlite"
import type { SessionKey } from "../controller/controller"

/** Discord の ID と、内部の user / session の対応 */
export class DiscordStore {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        discord_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS threads (
        thread_id TEXT PRIMARY KEY,
        discord_id TEXT NOT NULL REFERENCES users (discord_id),
        session_id TEXT NOT NULL UNIQUE
      ) STRICT;
    `)
  }

  link(threadId: string, discordId: string): SessionKey {
    const userId = this.userId(discordId)
    const sessionId = crypto.randomUUID()
    this.db
      .query(
        "INSERT INTO threads (thread_id, discord_id, session_id) VALUES (?, ?, ?)",
      )
      .run(threadId, discordId, sessionId)
    return { userId, sessionId }
  }

  /** スレッドの作成者本人でなければ null */
  find(threadId: string, discordId: string): SessionKey | null {
    return this.db
      .query<SessionKey, [string, string]>(
        `SELECT user_id AS userId, session_id AS sessionId
         FROM threads JOIN users USING (discord_id)
         WHERE thread_id = ? AND discord_id = ?`,
      )
      .get(threadId, discordId)
  }

  private userId(discordId: string) {
    this.db
      .query(
        "INSERT INTO users (discord_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
      )
      .run(discordId, crypto.randomUUID())
    const row = this.db
      .query<{ userId: string }, [string]>(
        "SELECT user_id AS userId FROM users WHERE discord_id = ?",
      )
      .get(discordId)
    if (!row) throw new Error("failed to register the user")
    return row.userId
  }
}

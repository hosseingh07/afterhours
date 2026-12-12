import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EVENT_TYPES, isEventType, type Event, type EventType } from "./events.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  tx_hash TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_type ON events(type);
CREATE TABLE IF NOT EXISTS seen (
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  PRIMARY KEY (source, item_id)
);
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
`;

interface EventRow {
  id: number | bigint;
  ts: string;
  type: string;
  payload: string;
  tx_hash: string | null;
}

/**
 * Append-only event log on top of Node's built-in SQLite. Everything the agent
 * does ends up here; positions, P&L and spend are derived from these rows, never stored separately.
 */
export class Store {
  readonly file: string;
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.file = path.resolve(file);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA);
  }

  append(type: EventType, payload: Record<string, unknown> = {}, txHash: string | null = null, now: Date = new Date()): Event {
    if (!isEventType(type)) throw new Error(`Unknown event type: ${String(type)}`);
    const ts = now.toISOString();
    const result = this.db
      .prepare("INSERT INTO events (ts, type, payload, tx_hash) VALUES (?, ?, ?, ?)")
      .run(ts, type, toJson(payload), txHash);
    return { id: Number(result.lastInsertRowid), ts, type, payload, tx_hash: txHash };
  }

  list(options: { afterId?: number; limit?: number; types?: readonly EventType[] } = {}): Event[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.afterId !== undefined) {
      clauses.push("id > ?");
      params.push(options.afterId);
    }
    if (options.types && options.types.length > 0) {
      clauses.push(`type IN (${options.types.map(() => "?").join(",")})`);
      params.push(...options.types);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = options.limit ? `LIMIT ${Math.max(0, Math.floor(options.limit))}` : "";
    const rows = this.db.prepare(`SELECT id, ts, type, payload, tx_hash FROM events ${where} ORDER BY id ASC ${limit}`).all(...params) as unknown as EventRow[];
    return rows.map((row) => ({
      id: Number(row.id),
      ts: row.ts,
      type: row.type as EventType,
      payload: safeParse(row.payload),
      tx_hash: row.tx_hash,
    }));
  }

  /** The newest events, returned oldest-first like `list`. */
  tail(limit: number): Event[] {
    const rows = this.db
      .prepare("SELECT id, ts, type, payload, tx_hash FROM events ORDER BY id DESC LIMIT ?")
      .all(Math.max(0, Math.floor(limit))) as unknown as EventRow[];
    return rows.reverse().map((row) => ({
      id: Number(row.id),
      ts: row.ts,
      type: row.type as EventType,
      payload: safeParse(row.payload),
      tx_hash: row.tx_hash,
    }));
  }

  count(type?: EventType): number {
    const row = type
      ? (this.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = ?").get(type) as { n: number })
      : (this.db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number });
    return Number(row.n);
  }

  seen(source: string, itemId: string): boolean {
    const row = this.db.prepare("SELECT 1 FROM seen WHERE source = ? AND item_id = ?").get(source, itemId);
    return row !== undefined;
  }

  markSeen(source: string, itemId: string, now: Date = new Date()): void {
    this.db.prepare("INSERT OR IGNORE INTO seen (source, item_id, ts) VALUES (?, ?, ?)").run(source, itemId, now.toISOString());
  }

  setting<T>(key: string): T | null {
    const row = this.db.prepare("SELECT v FROM kv WHERE k = ?").get(key) as { v: string } | undefined;
    if (!row) return null;
    return safeParse(row.v) as T;
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(key, toJson(value));
  }

  close(): void {
    this.db.close();
  }
}

/** Base-unit amounts are BigInts in memory; they are written as decimal strings so no event is lost to one. */
function toJson(value: unknown): string {
  return JSON.stringify(value, (_key, part) => (typeof part === "bigint" ? part.toString() : part));
}

function safeParse(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

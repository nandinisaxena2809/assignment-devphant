import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { applySchema } from "./schema";

export type SqliteDatabase = Database.Database;

/** Default on-disk database. Override with DATABASE_PATH (useful for Docker/tests). */
export function defaultDatabasePath(): string {
  return (
    process.env.DATABASE_PATH ??
    fileURLToPath(new URL("../../data/seathold.db", import.meta.url))
  );
}

export function openDatabase(filename: string): SqliteDatabase {
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true });
  }

  const db = new Database(filename);
  db.pragma("journal_mode = WAL"); // better concurrent readers, still durable
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000"); // wait for another process instead of failing instantly
  applySchema(db);
  return db;
}

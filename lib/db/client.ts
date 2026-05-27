import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { config } from "@/lib/config";

let db: Database.Database | null = null;

/**
 * Returns the process-wide singleton SQLite connection, opening it (and
 * creating the parent directory) on first call. WAL mode and foreign-key
 * enforcement are enabled. Synchronous by design — correct for this workload.
 */
export function getDb(): Database.Database {
  if (db) return db;

  const dbPath = config.db.path;
  const dir = path.dirname(dbPath);
  if (dir && dir !== "." && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

/** Closes and clears the singleton. Mainly for scripts and tests. */
export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

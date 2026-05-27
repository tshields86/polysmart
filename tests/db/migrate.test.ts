import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { runMigrations } from "@/lib/db/migrate";

const MIGRATIONS_DIR = path.join(process.cwd(), "lib/db/migrations");

function tableNames(db: Database.Database): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);
}

describe("runMigrations", () => {
  it("creates every table on a fresh database", () => {
    const db = new Database(":memory:");
    const { applied } = runMigrations(db, { migrationsDir: MIGRATIONS_DIR });

    expect(applied).toContain("001_init.sql");

    const tables = tableNames(db);
    for (const t of [
      "wallets",
      "leaderboard_snapshots",
      "markets",
      "trades",
      "backtest_runs",
      "simulated_trades",
      "_migrations",
    ]) {
      expect(tables).toContain(t);
    }
    db.close();
  });

  it("is idempotent — re-running applies nothing", () => {
    const db = new Database(":memory:");
    runMigrations(db, { migrationsDir: MIGRATIONS_DIR });
    const second = runMigrations(db, { migrationsDir: MIGRATIONS_DIR });
    expect(second.applied).toEqual([]);
    db.close();
  });
});

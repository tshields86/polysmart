import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, "migrations");

export interface MigrationResult {
  applied: string[];
}

/**
 * Applies every pending `*.sql` file in `migrationsDir` (sorted by filename) to
 * `db`, recording each in the `_migrations` table. Idempotent: files already
 * recorded are skipped, so re-running is a no-op. Each migration runs in its
 * own transaction.
 */
export function runMigrations(
  db: Database.Database,
  opts: { migrationsDir?: string; log?: (msg: string) => void } = {},
): MigrationResult {
  const migrationsDir = opts.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const log = opts.log ?? (() => {});

  db.exec(
    `CREATE TABLE IF NOT EXISTS _migrations (
       filename      TEXT PRIMARY KEY,
       applied_at_ts INTEGER NOT NULL
     );`,
  );

  const already = new Set(
    (db.prepare("SELECT filename FROM _migrations").all() as { filename: string }[]).map(
      (r) => r.filename,
    ),
  );

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const record = db.prepare(
    "INSERT INTO _migrations (filename, applied_at_ts) VALUES (?, ?)",
  );

  const applied: string[] = [];
  for (const file of files) {
    if (already.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    db.transaction(() => {
      db.exec(sql);
      record.run(file, Math.floor(Date.now() / 1000));
    })();
    applied.push(file);
    log(`applied ${file}`);
  }
  return { applied };
}

function main(): void {
  const { applied } = runMigrations(getDb(), { log: (m) => console.log(m) });
  console.log(
    applied.length === 0
      ? "No pending migrations."
      : `Applied ${applied.length} migration(s).`,
  );
}

// Run only when invoked directly (e.g. `npm run db:migrate`), not on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

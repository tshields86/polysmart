import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { config } from "@/lib/config";
import { getDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";

/**
 * Confirms the destructive reset. `--force`/`-y` skips the prompt. Refuses to
 * proceed non-interactively without a force flag, so it can't nuke data when
 * piped or run in CI by accident.
 */
async function confirm(): Promise<boolean> {
  if (process.argv.includes("--force") || process.argv.includes("-y")) return true;
  if (!process.stdin.isTTY) {
    console.error("Refusing to reset non-interactively. Pass --force to proceed.");
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) =>
    rl.question(`This DELETES ${config.db.path} and rebuilds it. Type "yes" to confirm: `, resolve),
  );
  rl.close();
  return answer.trim().toLowerCase() === "yes";
}

async function main(): Promise<void> {
  if (!(await confirm())) {
    console.log("Aborted.");
    process.exit(1);
  }

  // Remove the DB file plus any WAL/SHM sidecars left by journal_mode=WAL.
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = config.db.path + suffix;
    if (fs.existsSync(p)) fs.rmSync(p);
  }

  const { applied } = runMigrations(getDb(), { log: (m) => console.log(m) });
  console.log(`Rebuilt ${config.db.path} — applied ${applied.length} migration(s).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}

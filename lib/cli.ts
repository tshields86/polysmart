import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True when the module identified by `importMetaUrl` is the process entrypoint
 * (e.g. invoked via `tsx lib/jobs/sync-leaderboard.ts`). Lets a module export
 * its logic for import/testing while still running a CLI when executed directly.
 */
export function isEntrypoint(importMetaUrl: string): boolean {
  return (
    !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(importMetaUrl)
  );
}

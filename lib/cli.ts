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

/** Value of a `--name value` CLI flag, or undefined. */
export function getArg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** First positional (non-flag) argument after the script name, or undefined. */
export function getPositional(): string | undefined {
  return process.argv.slice(2).find((a) => !a.startsWith("--"));
}

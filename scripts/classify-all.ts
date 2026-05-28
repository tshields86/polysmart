import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { classifyAllWallets } from "@/lib/backtest/classify-wallets";

/**
 * classify:all — re-runs the MM/arb/smart-money classifier over every
 * non-excluded wallet. Run after sync:markets so resolution state is current.
 */
function main(): void {
  const summary = classifyAllWallets(getDb(), undefined, { log: (m) => console.log(m) });
  console.log(`Classified ${summary.walletsClassified} wallets:`);
  for (const [label, n] of Object.entries(summary.counts)) {
    console.log(`  ${label}: ${n}`);
  }
}

if (isEntrypoint(import.meta.url)) main();

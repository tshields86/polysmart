import type Database from "better-sqlite3";
import { config } from "@/lib/config";
import {
  insertBacktestRun,
  insertSimulatedTrade,
  selectAllMarkets,
  selectAllWalletTrades,
  selectLeaderboardAt,
} from "@/lib/db/queries";
import { classifyWallet, DEFAULT_THRESHOLDS } from "@/lib/backtest/filters";
import { computeMetrics, categorize } from "@/lib/backtest/metrics";
import { priceAtTime, type PricePoint } from "@/lib/backtest/pricing";
import { applySlippage } from "@/lib/backtest/slippage";
import type { MarketResolution, PositionTrade } from "@/lib/backtest/positions";
import type { BacktestMetrics, BacktestParams, SimulatedTrade } from "@/lib/backtest/types";

/**
 * Walk-forward backtest engine (TECHNICAL_SPEC §Backtest engine).
 *
 * For each rebalance date T, the watchlist is the leaderboard as of T filtered
 * to smart-money AS OF T (classification re-run on the pre-T trade slice — no
 * future leak). We copy each watchlist wallet's NEW BUY positions during
 * [T, T+P): fill at signal_ts + lag, price from observed trades + slippage,
 * one position per condition_id (no pyramiding). Exits hold to resolution by
 * default; unresolved positions at eval end are marked to market and flagged.
 */

const DAY = 86400;

interface EngineTrade extends PositionTrade {
  transactionHash: string;
}

interface MarketInfo {
  resolved: boolean;
  endDateTs: number | null;
  resolvedOutcomeIdx: number | null;
  resolvedOutcomePrice: number | null;
  category: string;
}

export interface BacktestResult {
  runId: number | null;
  metrics: BacktestMetrics;
  trades: SimulatedTrade[];
}

/**
 * Builds full params from config, requiring only the eval window. Overrides
 * with an `undefined` value are IGNORED (so a CLI flag the user didn't pass
 * doesn't clobber the config default).
 */
export function paramsFromConfig(overrides: Partial<BacktestParams> = {}): BacktestParams {
  const base: BacktestParams = {
    evalStartTs: 0,
    evalEndTs: 0,
    rebalanceSeconds: config.backtest.rebalanceDays * DAY,
    lagSeconds: config.backtest.lagSeconds,
    positionSizeUsd: config.backtest.positionSizeUsd,
    watchlistSize: config.watchlist.size,
    leaderboardWindow: config.watchlist.leaderboardWindow,
    mmFilterMode: "strict",
    thresholds: DEFAULT_THRESHOLDS,
    allowSourceExit: config.backtest.allowSourceExit,
  };
  const writable = base as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) writable[key] = value;
  }
  return base;
}

export interface BacktestProgress {
  step: number;
  totalSteps: number;
  date: string;
  watchlistSize: number;
  signalsSoFar: number;
}

export function runBacktest(
  db: Database.Database,
  params: BacktestParams,
  opts: {
    persist?: boolean;
    meta?: Record<string, unknown>;
    /** Called once per rebalance date. Left unset by the sweep to stay quiet. */
    onProgress?: (info: BacktestProgress) => void;
  } = {},
): BacktestResult {
  const persist = opts.persist ?? true;

  // --- Load everything once -------------------------------------------------
  const tradesByWallet = new Map<string, EngineTrade[]>();
  const priceByAsset = new Map<string, PricePoint[]>();
  for (const r of selectAllWalletTrades(db)) {
    const trade: EngineTrade = {
      conditionId: r.condition_id,
      asset: r.asset,
      side: r.side === "SELL" ? "SELL" : "BUY",
      size: r.size,
      usdcSize: r.usdc_size,
      price: r.price,
      timestamp: r.timestamp,
      outcomeIdx: r.outcome_idx,
      transactionHash: r.transaction_hash,
    };
    const wallet = tradesByWallet.get(r.proxy_wallet);
    if (wallet) wallet.push(trade);
    else tradesByWallet.set(r.proxy_wallet, [trade]);

    const points = priceByAsset.get(r.asset);
    const point = { timestamp: r.timestamp, price: r.price };
    if (points) points.push(point);
    else priceByAsset.set(r.asset, [point]);
  }
  // Per-wallet arrays are ts-ascending (query order); per-asset arrays are not.
  for (const points of priceByAsset.values()) points.sort((a, b) => a.timestamp - b.timestamp);

  const marketByCondition = new Map<string, MarketInfo>();
  const resolvedMarkets: { conditionId: string; endDateTs: number; resolution: MarketResolution }[] = [];
  for (const m of selectAllMarkets(db)) {
    marketByCondition.set(m.condition_id, {
      resolved: m.resolved === 1,
      endDateTs: m.end_date_ts,
      resolvedOutcomeIdx: m.resolved_outcome_idx,
      resolvedOutcomePrice: m.resolved_outcome_price,
      category: categorize(m.question ?? m.slug),
    });
    if (m.resolved === 1 && m.end_date_ts != null) {
      resolvedMarkets.push({
        conditionId: m.condition_id,
        endDateTs: m.end_date_ts,
        resolution: {
          resolved: true,
          endDateTs: m.end_date_ts,
          resolvedOutcomeIdx: m.resolved_outcome_idx,
          resolvedOutcomePrice: m.resolved_outcome_price,
        },
      });
    }
  }

  // --- As-of-T smart-money classification (memoized) ------------------------
  const classifyCache = new Map<string, string>();
  const isSmartAsOf = (wallet: string, t: number): boolean => {
    const key = `${wallet}|${t}`;
    let result = classifyCache.get(key);
    if (result === undefined) {
      const trades = (tradesByWallet.get(wallet) ?? []).filter((x) => x.timestamp < t);
      const resolutions = new Map<string, MarketResolution>();
      for (const rm of resolvedMarkets) if (rm.endDateTs < t) resolutions.set(rm.conditionId, rm.resolution);
      result = classifyWallet({ trades, resolutions, thresholds: params.thresholds }).classification;
      classifyCache.set(key, result);
    }
    return result === "smart_money";
  };

  // --- Walk-forward signal collection ---------------------------------------
  const takenConditions = new Set<string>();
  const sims: SimulatedTrade[] = [];
  const totalSteps = Math.floor((params.evalEndTs - params.evalStartTs) / params.rebalanceSeconds) + 1;
  let step = 0;

  for (let t = params.evalStartTs; t <= params.evalEndTs; t += params.rebalanceSeconds) {
    step += 1;
    const dateStr = new Date(t * 1000).toISOString().slice(0, 10);
    const leaderboard = selectLeaderboardAt(db, {
      date: dateStr,
      window: params.leaderboardWindow,
      sort_by: "profit",
    });

    const watchlist: string[] = [];
    for (const { proxy_wallet } of leaderboard) {
      if (params.mmFilterMode === "off" || isSmartAsOf(proxy_wallet, t)) watchlist.push(proxy_wallet);
      if (watchlist.length >= params.watchlistSize) break;
    }
    opts.onProgress?.({
      step,
      totalSteps,
      date: dateStr,
      watchlistSize: watchlist.length,
      signalsSoFar: sims.length,
    });
    if (watchlist.length === 0) continue;

    const windowEnd = Math.min(t + params.rebalanceSeconds, params.evalEndTs);
    const signals: { wallet: string; trade: EngineTrade }[] = [];
    for (const wallet of watchlist) {
      for (const trade of tradesByWallet.get(wallet) ?? []) {
        if (trade.side === "BUY" && trade.timestamp >= t && trade.timestamp < windowEnd) {
          signals.push({ wallet, trade });
        }
      }
    }
    signals.sort((a, b) => a.trade.timestamp - b.trade.timestamp);

    for (const { wallet, trade } of signals) {
      if (takenConditions.has(trade.conditionId)) continue; // no pyramiding
      const fillTs = trade.timestamp + params.lagSeconds;
      const base = priceAtTime(priceByAsset.get(trade.asset) ?? [], fillTs);
      if (base == null) continue; // too illiquid
      const fillPrice = applySlippage(base, "BUY", params.positionSizeUsd);
      takenConditions.add(trade.conditionId);
      sims.push({
        sourceTxHash: trade.transactionHash,
        sourceWallet: wallet,
        conditionId: trade.conditionId,
        asset: trade.asset,
        outcomeIdx: trade.outcomeIdx,
        side: "BUY",
        signalTs: trade.timestamp,
        fillTs,
        signalPrice: trade.price,
        fillPrice,
        sizeUsd: params.positionSizeUsd,
        sizeShares: params.positionSizeUsd / fillPrice,
        exitPrice: null,
        exitTs: null,
        pnlUsd: null,
        resolved: false,
        category: marketByCondition.get(trade.conditionId)?.category ?? "other",
      });
    }
  }

  // --- Exits ----------------------------------------------------------------
  for (const sim of sims) {
    if (params.allowSourceExit && applySourceExit(sim, tradesByWallet.get(sim.sourceWallet) ?? [])) {
      continue;
    }
    const info = marketByCondition.get(sim.conditionId);
    if (info && info.resolved && info.endDateTs != null && info.endDateTs <= params.evalEndTs) {
      const won = sim.outcomeIdx != null && info.resolvedOutcomeIdx === sim.outcomeIdx;
      const exitPrice = won ? (info.resolvedOutcomePrice ?? 1) : 0;
      sim.exitPrice = exitPrice;
      sim.exitTs = info.endDateTs;
      sim.pnlUsd = (exitPrice - sim.fillPrice) * sim.sizeShares;
      sim.resolved = true;
    } else {
      // Unresolved at eval end: mark to market, flag as paper.
      const mtm = priceAtTime(priceByAsset.get(sim.asset) ?? [], params.evalEndTs) ?? sim.fillPrice;
      sim.exitPrice = mtm;
      sim.exitTs = null;
      sim.pnlUsd = (mtm - sim.fillPrice) * sim.sizeShares;
      sim.resolved = false;
    }
  }

  const metrics = computeMetrics(sims, params.evalStartTs, params.evalEndTs);

  let runId: number | null = null;
  if (persist) {
    runId = insertBacktestRun(db, {
      created_at_ts: Math.floor(Date.now() / 1000),
      params_json: JSON.stringify(opts.meta ? { ...params, _meta: opts.meta } : params),
      eval_start_ts: params.evalStartTs,
      eval_end_ts: params.evalEndTs,
      n_signals: metrics.nSignals,
      n_resolved: metrics.nResolved,
      total_pnl_usd: metrics.totalPnlUsd,
      total_capital_deployed_usd: metrics.totalCapitalDeployedUsd,
      roi_pct: metrics.roiPct,
      sharpe: metrics.sharpe,
      max_dd_pct: metrics.maxDdPct,
      win_rate: metrics.winRate,
    });
    const id = runId;
    db.transaction(() => {
      for (const sim of sims) {
        insertSimulatedTrade(db, {
          backtest_run_id: id,
          source_tx_hash: sim.sourceTxHash,
          source_wallet: sim.sourceWallet,
          condition_id: sim.conditionId,
          asset: sim.asset,
          side: sim.side,
          signal_ts: sim.signalTs,
          fill_ts: sim.fillTs,
          signal_price: sim.signalPrice,
          fill_price: sim.fillPrice,
          size_usd: sim.sizeUsd,
          size_shares: sim.sizeShares,
          exit_price: sim.exitPrice,
          pnl_usd: sim.pnlUsd,
          resolved: sim.resolved ? 1 : 0,
        });
      }
    })();
  }

  return { runId, metrics, trades: sims };
}

/** Exits a position when the source wallet first sells the same asset after fill. */
function applySourceExit(sim: SimulatedTrade, sourceTrades: EngineTrade[]): boolean {
  const sell = sourceTrades.find(
    (t) =>
      t.side === "SELL" &&
      t.conditionId === sim.conditionId &&
      t.asset === sim.asset &&
      t.timestamp > sim.fillTs,
  );
  if (!sell) return false;
  const exitPrice = applySlippage(sell.price, "SELL", sim.sizeUsd);
  sim.exitPrice = exitPrice;
  sim.exitTs = sell.timestamp;
  sim.pnlUsd = (exitPrice - sim.fillPrice) * sim.sizeShares;
  sim.resolved = true;
  return true;
}

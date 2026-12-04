#!/usr/bin/env node
/**
 * LongTail Sentinel CLI — Autonomous Solana Long-Tail Liquidity Risk & Guardrail Tool.
 *
 * Commands:
 *   node cli.mjs audit <pool_or_mint_or_symbol> [--order 5000] [--max-slippage 1.0] [--policy balanced] [--json|--markdown] [--offline]
 *   node cli.mjs scout [--feed trending|new] [--order 5000] [--policy balanced] [--limit 12] [--json] [--offline]
 *   node cli.mjs snapshot
 *
 * Exit codes for `audit` (CI / Trading Bot Guardrail compatible):
 *   0 = TRADE (cleared)
 *   2 = SPLIT-ROUTE (requires TWAP / reduced clip)
 *   3 = AVOID (guardrail blocked)
 *   1 = Error / Invalid query
 */

import fs from 'node:fs';
import path from 'node:path';
import { getRuntimeConfig, readLocalSnapshot, SNAPSHOT_PATH } from './src/env.mjs';
import { CoinGeckoSentinelClient } from './docs/js/coingecko_client.mjs';
import { runAutonomousTriage, buildMarkdownDossier, buildJsonDossier } from './docs/js/agent_triage.mjs';
import { formatUsd, formatPct, formatAgeHours } from './docs/js/formatters.mjs';

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] || 'help';
  const positional = [];
  const flags = {};

  for (let i = 1; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, positional, flags };
}

function makeClient() {
  const cfg = getRuntimeConfig();
  return new CoinGeckoSentinelClient({
    apiKey: cfg.apiKey,
    apiTier: cfg.apiTier,
    cacheTtlMs: cfg.cacheTtlMs,
    snapshotLoader: readLocalSnapshot,
  });
}

function printHelp() {
  console.log(`LongTail Sentinel CLI v1.0.0 — Powered by CoinGecko & GeckoTerminal APIs

Usage:
  node cli.mjs audit <mint_or_pool_or_symbol> [options]
  node cli.mjs scout [--feed trending|new] [--limit 12] [--order 5000] [--policy balanced] [--json] [--offline]
  node cli.mjs snapshot

Audit Options:
  --order <usd>          Target order size in USD (default: 5000)
  --max-slippage <pct>   Max acceptable AMM price impact % (default: 1.0)
  --policy <level>       conservative | balanced | aggressive (default: balanced)
  --json                 Emit structured JSON Risk Dossier
  --markdown             Emit Markdown Risk Dossier
  --offline              Evaluate strictly against local docs/data/snapshot.json

Exit Codes (audit):
  0 = TRADE | 2 = SPLIT-ROUTE | 3 = AVOID | 1 = Error`);
}

async function cmdSnapshot() {
  const client = makeClient();
  console.error('[snapshot] Fetching live CoinGecko v3 + GeckoTerminal v2 Solana feeds (staggered)...');
  const bundle = await client.fetchMarketBundle({ preferLive: true, politeDelayMs: 1100 });

  // Capture real 24h hourly OHLCV candles for top 5 trending pools + top 3 new pools (politely paced)
  const ohlcvByPool = {};
  const targets = [
    ...(bundle.trendingPools || []).slice(0, 5),
    ...(bundle.newPools || []).slice(0, 3),
  ];
  for (const pool of targets) {
    if (!pool?.poolAddress || ohlcvByPool[pool.poolAddress]) continue;
    await new Promise((r) => setTimeout(r, 1100));
    const candles = await client.fetchPoolOhlcv(pool.poolAddress, { preferLive: true });
    if (candles.length > 0) {
      ohlcvByPool[pool.poolAddress] = candles;
      console.error(`  [ohlcv] ${pool.name} (${pool.poolAddress.slice(0, 8)}…): ${candles.length} hourly candles`);
    }
  }

  const snapshotPayload = {
    capturedAt: new Date().toISOString(),
    attribution: 'Data provided by CoinGecko API v3 & GeckoTerminal On-Chain API v2',
    global: bundle.global,
    solanaMarkets: bundle.solanaMarkets,
    cgTrending: bundle.cgTrending,
    trendingPools: bundle.trendingPools,
    newPools: bundle.newPools,
    ohlcvByPool,
  };

  await fs.promises.mkdir(path.dirname(SNAPSHOT_PATH), { recursive: true });
  await fs.promises.writeFile(SNAPSHOT_PATH, JSON.stringify(snapshotPayload, null, 2), 'utf8');
  console.log(
    JSON.stringify({
      ok: true,
      path: SNAPSHOT_PATH,
      capturedAt: snapshotPayload.capturedAt,
      mode: bundle.mode,
      trendingPools: snapshotPayload.trendingPools.length,
      newPools: snapshotPayload.newPools.length,
      solanaMarkets: snapshotPayload.solanaMarkets.length,
      ohlcvCaptured: Object.keys(ohlcvByPool).length,
    }, null, 2)
  );
}

async function cmdScout(flags) {
  const client = makeClient();
  const preferLive = !flags.offline;
  const feed = flags.feed === 'new' ? 'new' : 'trending';
  const limit = Math.max(1, Math.min(40, Number(flags.limit || 12)));
  const orderUsd = Number(flags.order || 5000);
  const maxSlippagePct = Number(flags['max-slippage'] || 1.0);
  const policy = String(flags.policy || 'balanced');

  const bundle = await client.fetchMarketBundle({ preferLive, politeDelayMs: 600 });
  const list = (feed === 'new' ? bundle.newPools : bundle.trendingPools).slice(0, limit);

  const audited = list.map((pool) => {
    const ohlcv = bundle.ohlcvByPool?.[pool.poolAddress] || [];
    return runAutonomousTriage(pool, { orderUsd, maxSlippagePct, policy, ohlcv });
  });

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          mode: bundle.mode,
          capturedAt: bundle.capturedAt,
          feed,
          orderUsd,
          maxSlippagePct,
          policy,
          count: audited.length,
          results: audited.map((r) => ({
            pair: r.pool.name,
            dex: r.pool.dexName,
            poolAddress: r.pool.poolAddress,
            baseMint: r.pool.baseMint,
            reserveUsd: r.pool.reserveUsd,
            volume24hUsd: r.pool.volume24hUsd,
            fragilityScore: r.fragility.fragilityScore,
            riskTier: r.fragility.riskTier,
            verdict: r.verdict,
            maxSafeOrderUsd: r.twap.maxSafeSingleOrderUsd,
            singleShotImpactPct: r.twap.singleShotImpactPct,
          })),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\nLONGTAIL SENTINEL // SOLANA ${feed.toUpperCase()} SCOUT [${bundle.liveStatus}] (${policy} · ${formatUsd(orderUsd)} order · <=${maxSlippagePct}% cap)`);
  console.log('Data provided by CoinGecko API & GeckoTerminal\n');
  console.log(
    `${'PAIR'.padEnd(20)} ${'DEX'.padEnd(14)} ${'LIQ'.padStart(9)} ${'VOL 24H'.padStart(9)} ${'AGE'.padStart(6)} ${'IMPACT'.padStart(8)} ${'FRAG'.padStart(6)} ${'MAX<=1%'.padStart(9)}  VERDICT`
  );
  console.log('-'.repeat(98));
  for (const r of audited) {
    const p = r.pool;
    const age = r.fragility.metrics.ageHours !== null ? formatAgeHours(r.fragility.metrics.ageHours) : 'n/a';
    console.log(
      `${p.name.slice(0, 19).padEnd(20)} ${p.dexName.slice(0, 13).padEnd(14)} ${formatUsd(p.reserveUsd).padStart(9)} ${formatUsd(p.volume24hUsd).padStart(9)} ${age.padStart(6)} ${(r.twap.singleShotImpactPct.toFixed(2) + '%').padStart(8)} ${(r.fragility.fragilityScore + '/100').padStart(6)} ${formatUsd(r.twap.maxSafeSingleOrderUsd).padStart(9)}  ${r.verdict}`
    );
  }
}

async function cmdAudit(query, flags) {
  if (!query) {
    console.error('Error: missing <pool_or_mint_or_symbol>. Example: node cli.mjs audit JUP --order 5000');
    process.exit(1);
  }

  const client = makeClient();
  const preferLive = !flags.offline;
  const orderUsd = Number(flags.order || 5000);
  const maxSlippagePct = Number(flags['max-slippage'] || 1.0);
  const policy = String(flags.policy || 'balanced');

  const snapshot = await readLocalSnapshot().catch(() => null);
  const localPools = [
    ...(snapshot?.trendingPools || []),
    ...(snapshot?.newPools || []),
  ];

  const { pool, source } = await client.lookupSolanaPool(query, { localPools, preferLive });
  const ohlcv = await client.fetchPoolOhlcv(pool.poolAddress, { preferLive });
  const report = runAutonomousTriage(pool, { orderUsd, maxSlippagePct, policy, ohlcv });
  report.lookupSource = source;

  if (flags.json) {
    console.log(buildJsonDossier(report));
  } else if (flags.markdown) {
    console.log(buildMarkdownDossier(report));
  } else {
    console.log(`\n=== LONGTAIL SENTINEL AUDIT: ${pool.name} (${pool.dexName}) ===`);
    console.log(`Verdict:      ${report.verdict} (Confidence ${report.confidence}% · Policy: ${report.policy.label})`);
    console.log(`Headline:     ${report.verdictHeadline}`);
    console.log(`Fragility:    ${report.fragility.fragilityScore}/100 (${report.fragility.riskTier})`);
    console.log(`Pool / Mint:  ${pool.poolAddress} | ${pool.baseMint}`);
    console.log(`Telemetry:    Liq ${formatUsd(pool.reserveUsd)} | Vol24h ${formatUsd(pool.volume24hUsd)} | 24h ${formatPct(pool.priceChangeH24)}`);
    console.log(`Execution:    ${formatUsd(orderUsd)} single-shot = ${report.twap.singleShotImpactPct.toFixed(2)}% impact | Max <=${maxSlippagePct}% = ${formatUsd(report.twap.maxSafeSingleOrderUsd)}`);
    if (report.twap.needsSplit) {
      console.log(`TWAP Plan:    ${report.twap.slices} x ${formatUsd(report.twap.sliceSizeUsd)} every ${report.twap.intervalMinutes}m (est. savings ${formatUsd(report.twap.estimatedSavingsUsd)})`);
    }
    console.log(`\nGuardrails:`);
    for (const c of report.checks) {
      console.log(`  [${c.status.padEnd(5)}] ${c.title}: ${c.detail}`);
    }
    console.log(`\nAttribution:  Data provided by CoinGecko API & GeckoTerminal (${report.solanaLinks.geckoTerminalUrl})`);
  }

  // Deterministic guardrail exit codes for shell / trading bot integration
  if (report.verdict === 'TRADE') process.exit(0);
  if (report.verdict === 'SPLIT-ROUTE') process.exit(2);
  process.exit(3);
}

async function main() {
  const { cmd, positional, flags } = parseArgs(process.argv);
  try {
    if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
      printHelp();
      return;
    }
    if (cmd === 'snapshot') {
      await cmdSnapshot();
      return;
    }
    if (cmd === 'scout') {
      await cmdScout(flags);
      return;
    }
    if (cmd === 'audit') {
      await cmdAudit(positional[0], flags);
      return;
    }
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();

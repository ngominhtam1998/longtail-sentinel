#!/usr/bin/env node
/**
 * LongTail Sentinel — Comprehensive Automated Verification Suite (Zero External Test Frameworks).
 * Covers real CoinGecko/GeckoTerminal parsers, all 6 fragility pillars, exact AMM math,
 * TWAP slicer, rate-limit cache fallback, CLI exit codes, MCP JSON-RPC server, SVG charts, and HTTP server.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isValidSolanaAddress, formatUsd, formatPrice, formatAgeHours } from '../docs/js/formatters.mjs';
import {
  PILLAR_WEIGHTS,
  computeSingleHopImpact,
  computeMultiHopImpact,
  computeMaxSafeOrder,
  computeSlippageCurve,
  computeTwapPlan,
  computeOhlcvMetrics,
  evaluatePoolFragility,
} from '../docs/js/risk_engine.mjs';
import {
  parseGeckoTerminalResponse,
  parseCoinGeckoGlobal,
  parseSolanaMarkets,
  parseCoinGeckoTrending,
  CoinGeckoSentinelClient,
} from '../docs/js/coingecko_client.mjs';
import {
  runAutonomousTriage,
  buildMarkdownDossier,
  buildJsonDossier,
} from '../docs/js/agent_triage.mjs';
import {
  renderFragilityRadarSvg,
  renderSlippageCurveSvg,
  renderOhlcvCandlesSvg,
} from '../docs/js/charts.mjs';
import { processJsonRpcRequest } from '../src/mcp_server.mjs';
import { createSentinelServer } from '../server.mjs';
import { readLocalSnapshot, ROOT_DIR } from '../src/env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
  }
}

const HEALTHY_DEEP_POOL = {
  id: 'solana_DeepPool1111111111111111111111111111111',
  network: 'solana',
  poolAddress: 'DeepPool111111111111111111111111111111111111',
  name: 'JUP / USDC',
  baseSymbol: 'JUP',
  baseName: 'Jupiter',
  baseMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  coingeckoCoinId: 'jupiter-exchange-solana',
  quoteSymbol: 'USDC',
  dexId: 'orca',
  dexName: 'Orca',
  feeRate: 0.0025,
  createdAt: new Date(Date.now() - 120 * 24 * 3600_000).toISOString(),
  priceUsd: 0.92,
  reserveUsd: 4_500_000,
  fdvUsd: 18_000_000,
  volume24hUsd: 6_200_000,
  priceChangeH1: 0.8,
  priceChangeH24: 4.2,
  txH1: { buys: 145, sells: 132, buyers: 112, sellers: 105, uniqueTraders: 195 },
  txH24: { buys: 3420, sells: 3180, buyers: 2210, sellers: 2040, uniqueTraders: 3650 },
};

const MID_SPLIT_POOL = {
  id: 'solana_MidPool2222222222222222222222222222222',
  network: 'solana',
  poolAddress: 'MidPool2222222222222222222222222222222222222',
  name: 'TNSR / SOL',
  baseSymbol: 'TNSR',
  baseName: 'Tensor',
  baseMint: 'TNSRxcUxoT9xBG3de7PiJyTDYu7kskLqcpddxnEJAS6',
  coingeckoCoinId: 'tensor',
  quoteSymbol: 'SOL',
  dexId: 'raydium',
  dexName: 'Raydium',
  feeRate: 0.0025,
  createdAt: new Date(Date.now() - 30 * 24 * 3600_000).toISOString(),
  priceUsd: 0.44,
  reserveUsd: 420_000,
  fdvUsd: 3_500_000,
  volume24hUsd: 840_000,
  priceChangeH1: 1.4,
  priceChangeH24: 7.6,
  txH1: { buys: 42, sells: 38, buyers: 35, sellers: 30, uniqueTraders: 58 },
  txH24: { buys: 920, sells: 860, buyers: 610, sellers: 575, uniqueTraders: 980 },
};

const RUG_HONEYPOT_POOL = {
  id: 'solana_RugPool3333333333333333333333333333333',
  network: 'solana',
  poolAddress: 'RugPool3333333333333333333333333333333333333',
  name: 'SCAM / SOL',
  baseSymbol: 'SCAM',
  baseName: 'ScamCoin',
  baseMint: 'ScamMint111111111111111111111111111111111111',
  coingeckoCoinId: null,
  quoteSymbol: 'SOL',
  dexId: 'pumpswap',
  dexName: 'PumpSwap',
  feeRate: 0.0025,
  createdAt: new Date(Date.now() - 18 * 60_000).toISOString(), // 18 minutes old
  priceUsd: 0.00042,
  reserveUsd: 4_800,
  fdvUsd: 3_200_000,
  volume24hUsd: 320_000, // 66x turnover wash anomaly
  priceChangeH1: 94.0,
  priceChangeH24: 280.0,
  txH1: { buys: 140, sells: 2, buyers: 15, sellers: 1, uniqueTraders: 16 },
  txH24: { buys: 310, sells: 2, buyers: 28, sellers: 1, uniqueTraders: 29 },
};

console.log('\nLongTail Sentinel — Automated Verification Suite\n');

await test('01. Pillar weights sum strictly to 1.00', () => {
  const sum = Object.values(PILLAR_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-9, `Expected weight sum 1.0, got ${sum}`);
});

await test('02. Solana Base58 address validation & formatting edge cases', () => {
  assert.equal(isValidSolanaAddress('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true);
  assert.equal(isValidSolanaAddress('So11111111111111111111111111111111111111112'), true);
  assert.equal(isValidSolanaAddress('0x1234567890abcdef1234567890abcdef12345678'), false);
  assert.equal(isValidSolanaAddress('SHORT'), false);
  assert.equal(formatUsd(1_250_000), '$1.25M');
  assert.equal(formatPrice(0.00023), '$0.0002300');
  assert.equal(formatAgeHours(0.5), '30m');
});

await test('03. Exact constant-product AMM slippage math (x*y=k)', () => {
  // Reserve R = $200,000 => side reserve x = y = $100,000, fee f = 0.0025
  // Order dx = $10,000 => dxEff = $9,975
  // Pure price impact = 9975 / (100000 + 9975) = 9.070243%
  const res = computeSingleHopImpact(10_000, 200_000, 0.0025);
  assert.ok(Math.abs(res.priceImpactPct - 9.0702) < 0.01, `Got ${res.priceImpactPct}`);
  assert.ok(res.totalCostPct > res.priceImpactPct, 'Total cost must exceed pure impact by fee');
  assert.ok(res.outputUsd > 0 && res.outputUsd < 10_000);
  assert.equal(computeSingleHopImpact(0, 200_000).priceImpactPct, 0);
  assert.equal(computeSingleHopImpact(5000, 0).priceImpactPct, 100);
});

await test('04. Closed-form Max Safe Order inverts AMM price impact exactly', () => {
  for (const reserve of [40_000, 250_000, 3_200_000]) {
    for (const cap of [0.5, 1.0, 2.0]) {
      const maxOrder = computeMaxSafeOrder(reserve, cap, 0.0025);
      const check = computeSingleHopImpact(maxOrder, reserve, 0.0025);
      assert.ok(
        Math.abs(check.priceImpactPct - cap) < 0.005,
        `Reserve=${reserve}, cap=${cap}% -> maxOrder=${maxOrder}, check=${check.priceImpactPct}%`
      );
    }
  }
});

await test('05. Multi-hop route cost models 2-hop Token->SOL->USDC vs direct USDC', () => {
  const direct = computeMultiHopImpact(25_000, 500_000, 0.0025, 'USDC');
  const twoHop = computeMultiHopImpact(25_000, 500_000, 0.0025, 'SOL');
  assert.equal(direct.hops, 1);
  assert.equal(twoHop.hops, 2);
  assert.ok(twoHop.twoHopTotalCostPct > direct.totalCostPct, '2-hop SOL->USDC must add hop-2 fee+slippage');
});

await test('06. Interactive TWAP slice calculator enforces per-slice cap & saves execution cost', () => {
  // Reserve $420k => max <=1% clip ~$2,126. For $10,000 order => 5 slices of $2,000
  const plan = computeTwapPlan(MID_SPLIT_POOL, 10_000, 1.0);
  assert.equal(plan.needsSplit, true);
  assert.ok(plan.slices >= 4 && plan.slices <= 6, `Unexpected slices: ${plan.slices}`);
  assert.ok(plan.perSliceImpactPct <= 1.01, `Per-slice impact exceeded cap: ${plan.perSliceImpactPct}`);
  assert.ok(plan.singleShotImpactPct > 4.0, `Expected high single-shot impact, got ${plan.singleShotImpactPct}`);
  assert.ok(plan.estimatedSavingsUsd > 0, 'TWAP must save execution cost vs lump-sum');
  assert.ok(plan.intervalMinutes > 0);
});

await test('07. GeckoTerminal JSON:API parser resolves included base_token, quote_token & dex', () => {
  const samplePayload = {
    data: [
      {
        id: 'solana_PoolAddr123',
        type: 'pool',
        attributes: {
          address: 'PoolAddr123',
          name: 'BB84 / SOL',
          pool_created_at: '2026-11-07T15:59:16Z',
          base_token_price_usd: '0.00023',
          quote_token_price_usd: '67.35',
          reserve_in_usd: '41451.18',
          fdv_usd: '195640.09',
          volume_usd: { h1: '2270.3', h6: '20299.8', h24: '121034.5' },
          price_change_percentage: { m5: '-0.07', h1: '18.51', h6: '36.6', h24: '113.26' },
          transactions: {
            h1: { buys: 63, sells: 34, buyers: 55, sellers: 33, unique_traders: 66 },
            h24: { buys: 3957, sells: 1429, buyers: 3739, sellers: 1292, unique_traders: 4475 },
          },
        },
        relationships: {
          base_token: { data: { id: 'solana_BB84Mint' } },
          quote_token: { data: { id: 'solana_So11112' } },
          dex: { data: { id: 'raydium' } },
        },
      },
    ],
    included: [
      {
        id: 'solana_BB84Mint',
        type: 'token',
        attributes: { address: 'BB84Mint', symbol: 'BB84', name: 'BB84', coingecko_coin_id: 'bb84' },
      },
      { id: 'solana_So11112', type: 'token', attributes: { address: 'So11112', symbol: 'SOL', name: 'Wrapped SOL' } },
      { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } },
    ],
  };
  const parsed = parseGeckoTerminalResponse(samplePayload, 'trending');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].baseMint, 'BB84Mint');
  assert.equal(parsed[0].dexName, 'Raydium');
  assert.equal(parsed[0].coingeckoCoinId, 'bb84');
  assert.equal(parsed[0].txH24.uniqueTraders, 4475);
});

await test('08. CoinGecko v3 global, solana-ecosystem markets & trending parsers', () => {
  const g = parseCoinGeckoGlobal({
    data: {
      active_cryptocurrencies: 17000,
      markets: 1200,
      total_market_cap: { usd: 3_100_000_000_000 },
      total_volume: { usd: 115_000_000_000 },
      market_cap_percentage: { btc: 56.4, eth: 11.8, sol: 3.1 },
      market_cap_change_percentage_24h_usd: 2.34,
      updated_at: 1796360000,
    },
  });
  assert.equal(g.btcDominancePct, 56.4);
  const mkts = parseSolanaMarkets([
    {
      id: 'solana',
      symbol: 'sol',
      name: 'Solana',
      current_price: 185.2,
      market_cap: 90_000_000_000,
      total_volume: 4_000_000_000,
      price_change_percentage_1h_in_currency: 0.4,
      price_change_percentage_24h: 3.1,
      price_change_percentage_7d_in_currency: 8.2,
      market_cap_rank: 5,
    },
  ]);
  assert.equal(mkts[0].symbol, 'SOL');
  const tr = parseCoinGeckoTrending({ coins: [{ item: { id: 'jup', symbol: 'jup', name: 'Jupiter', data: { price: 0.9 } } }] });
  assert.equal(tr[0].symbol, 'JUP');
});

await test('09. Deep healthy Solana pool evaluates LOW fragility & TRADE verdict', () => {
  const report = runAutonomousTriage(HEALTHY_DEEP_POOL, { orderUsd: 5000, maxSlippagePct: 1.0, policy: 'balanced' });
  assert.equal(report.verdict, 'TRADE');
  assert.equal(report.fragility.riskTier, 'LOW');
  assert.ok(report.fragility.fragilityScore <= 30, `Got ${report.fragility.fragilityScore}`);
  assert.equal(report.counts.block, 0);
  assert.equal(report.counts.warn, 0);
});

await test('10. Mid-liquidity pool with $5k order triggers SPLIT-ROUTE & actionable TWAP plan', () => {
  const report = runAutonomousTriage(MID_SPLIT_POOL, { orderUsd: 5000, maxSlippagePct: 1.0, policy: 'balanced' });
  assert.equal(report.verdict, 'SPLIT-ROUTE');
  assert.equal(report.twap.needsSplit, true);
  assert.ok(report.twap.slices >= 2);
  assert.ok(report.checks.some((c) => c.code === 'SLIPPAGE_SPLIT_REQUIRED'));
});

await test('11. Thin ultra-new honeypot/wash pool triggers CRITICAL fragility & AVOID verdict', () => {
  const report = runAutonomousTriage(RUG_HONEYPOT_POOL, { orderUsd: 5000, maxSlippagePct: 1.0, policy: 'balanced' });
  assert.equal(report.verdict, 'AVOID');
  assert.equal(report.fragility.riskTier, 'CRITICAL');
  assert.ok(report.fragility.fragilityScore >= 75, `Got ${report.fragility.fragilityScore}`);
  const codes = new Set(report.checks.map((c) => c.code));
  assert.ok(codes.has('THIN_RESERVE_CRITICAL'));
  assert.ok(codes.has('FRAGILITY_CEILING_BREACH'));
  assert.ok(codes.has('ORDERFLOW_TOXIC'));
  assert.ok(codes.has('NEW_POOL_SNIPER_ZONE'));
});

await test('12. OHLCV realized volatility calculator computes accurate range & sigma', () => {
  const syntheticCandles = [
    [1796300000, 1.0, 1.05, 0.98, 1.02, 5000],
    [1796303600, 1.02, 1.08, 1.01, 1.06, 6200],
    [1796307200, 1.06, 1.12, 1.04, 1.05, 7100],
    [1796310800, 1.05, 1.15, 1.03, 1.14, 9800],
  ];
  const m = computeOhlcvMetrics(syntheticCandles);
  assert.equal(m.candles, 4);
  assert.equal(m.high24h, 1.15);
  assert.equal(m.low24h, 0.98);
  assert.ok(m.rangePct > 17 && m.rangePct < 18);
  assert.ok(m.hourlyVolPct > 0);
});

await test('13. Markdown & JSON Risk Dossiers contain provenance, Solana URLs & CoinGecko attribution', () => {
  const report = runAutonomousTriage(MID_SPLIT_POOL, { orderUsd: 5000, maxSlippagePct: 1.0 });
  const md = buildMarkdownDossier(report);
  const js = buildJsonDossier(report);
  assert.ok(md.includes('Data provided by [CoinGecko API]'));
  assert.ok(md.includes('https://www.geckoterminal.com/solana/pools/'));
  assert.ok(md.includes('https://solscan.io/token/'));
  assert.ok(md.includes('https://jup.ag/swap/'));
  assert.ok(!md.includes('NaN') && !md.includes('undefined'));
  const parsed = JSON.parse(js);
  assert.equal(parsed.verdict, 'SPLIT-ROUTE');
});

await test('14. API client handles HTTP 429 rate limits gracefully via snapshot fallback + TTL cache', async () => {
  let fetchCalls = 0;
  const mock429Fetch = async () => {
    fetchCalls++;
    return { ok: false, status: 429, json: async () => ({}) };
  };
  const snap = await readLocalSnapshot();
  const client = new CoinGeckoSentinelClient({
    fetchImpl: mock429Fetch,
    snapshotLoader: async () => snap,
  });
  const bundle = await client.fetchMarketBundle({ preferLive: true, politeDelayMs: 0 });
  assert.equal(bundle.mode, 'snapshot');
  assert.equal(bundle.rateLimited, true);
  assert.ok(bundle.trendingPools.length >= 10);
  assert.ok(fetchCalls >= 1);

  // Verify TTL caching on 200 responses
  let okCalls = 0;
  const mockOkFetch = async () => {
    okCalls++;
    return { ok: true, status: 200, json: async () => ({ data: { total_market_cap: { usd: 1e12 } } }) };
  };
  const cachedClient = new CoinGeckoSentinelClient({ fetchImpl: mockOkFetch, cacheTtlMs: 60_000 });
  await cachedClient._fetchJson('https://api.coingecko.com/api/v3/global');
  await cachedClient._fetchJson('https://api.coingecko.com/api/v3/global');
  assert.equal(okCalls, 1, 'Second fetch within TTL must hit in-memory cache');
});

await test('15. Real captured docs/data/snapshot.json validates cleanly across all 40 live pools', async () => {
  const snap = await readLocalSnapshot();
  assert.ok(snap, 'snapshot.json must exist');
  assert.ok(snap.trendingPools.length >= 15, `Expected >=15 trending pools, got ${snap.trendingPools.length}`);
  assert.ok(snap.newPools.length >= 15, `Expected >=15 new pools, got ${snap.newPools.length}`);
  assert.ok(snap.solanaMarkets.length >= 10, `Expected >=10 solana markets`);
  assert.ok(Object.keys(snap.ohlcvByPool || {}).length >= 1, 'Expected captured live OHLCV candles');

  for (const pool of [...snap.trendingPools, ...snap.newPools]) {
    const r = runAutonomousTriage(pool, { orderUsd: 5000, maxSlippagePct: 1.0, ohlcv: snap.ohlcvByPool?.[pool.poolAddress] });
    assert.ok(['TRADE', 'SPLIT-ROUTE', 'AVOID'].includes(r.verdict));
    assert.ok(Number.isFinite(r.fragility.fragilityScore) && r.fragility.fragilityScore >= 0 && r.fragility.fragilityScore <= 100);
    assert.ok(Number.isFinite(r.twap.singleShotImpactPct));
  }
});

await test('16. SVG chart renderers produce valid crisp SVG markup without NaN', () => {
  const report = runAutonomousTriage(MID_SPLIT_POOL, { orderUsd: 5000, maxSlippagePct: 1.0 });
  const radar = renderFragilityRadarSvg(report.fragility.pillars, report.fragility.fragilityScore);
  const curve = renderSlippageCurveSvg(report.slippageCurve, 5000, 1.0, report.twap);
  const ohlcv = renderOhlcvCandlesSvg([
    [1796300000, 0.4, 0.45, 0.39, 0.43, 12000],
    [1796303600, 0.43, 0.47, 0.41, 0.44, 15000],
  ]);
  for (const [label, svg] of [['radar', radar], ['curve', curve], ['ohlcv', ohlcv]]) {
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `${label} invalid SVG wrapper`);
    assert.ok(!svg.includes('NaN'), `${label} SVG contains NaN`);
  }
});

await test('17. CLI scout & audit commands work offline with deterministic exit codes (0/2/3/1)', async () => {
  const cliPath = path.join(ROOT_DIR, 'cli.mjs');
  const scoutOut = execFileSync(process.execPath, [cliPath, 'scout', '--offline', '--limit', '5', '--json'], {
    encoding: 'utf8',
  });
  const scoutJson = JSON.parse(scoutOut);
  assert.equal(scoutJson.count, 5);

  const targetAddr = scoutJson.results[0].poolAddress;
  let exitCode = 0;
  let auditStdout = '';
  try {
    auditStdout = execFileSync(process.execPath, [cliPath, 'audit', targetAddr, '--offline', '--json'], {
      encoding: 'utf8',
    });
  } catch (err) {
    exitCode = err.status;
    auditStdout = err.stdout?.toString('utf8') || '';
  }
  const auditJson = JSON.parse(auditStdout);
  const expectedExit = auditJson.verdict === 'TRADE' ? 0 : auditJson.verdict === 'SPLIT-ROUTE' ? 2 : 3;
  assert.equal(exitCode, expectedExit, `Verdict ${auditJson.verdict} should exit ${expectedExit}, got ${exitCode}`);

  // Missing argument must exit 1
  let badExit = 0;
  try {
    execFileSync(process.execPath, [cliPath, 'audit'], { stdio: 'pipe' });
  } catch (err) {
    badExit = err.status;
  }
  assert.equal(badExit, 1);
});

await test('18. MCP JSON-RPC 2.0 server handles initialize, tools/list, and tools/call', async () => {
  const initRes = await processJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(initRes.result.serverInfo.name, 'longtail-sentinel-mcp');

  const listRes = await processJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listRes.result.tools.length, 3);

  const slipRes = await processJsonRpcRequest({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'compute_amm_slippage', arguments: { orderUsd: 5000, reserveUsd: 200_000, maxSlippagePct: 1.0 } },
  });
  const slipData = JSON.parse(slipRes.result.content[0].text);
  assert.ok(slipData.priceImpactPct > 4 && slipData.maxSafeOrderUsd > 1000);

  const snap = await readLocalSnapshot();
  const auditRes = await processJsonRpcRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'audit_solana_pool', arguments: { query: snap.trendingPools[0].poolAddress, offline: true } },
  });
  const auditData = JSON.parse(auditRes.result.content[0].text);
  assert.ok(['TRADE', 'SPLIT-ROUTE', 'AVOID'].includes(auditData.verdict));
});

await test('19. Local HTTP server serves /api/health and docs/index.html with HTTP 200', async () => {
  const server = createSentinelServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const hRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(hRes.status, 200);
    const health = await hRes.json();
    assert.equal(health.ok, true);

    const idxRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(idxRes.status, 200);
    const html = await idxRes.text();
    assert.ok(html.includes('LONGTAIL SENTINEL'));
    assert.ok(html.includes('Data provided by CoinGecko'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

console.log(`\nResult: ${passed}/${passed + failed} PASSED (${failed} failed)\n`);
if (failed > 0) process.exit(1);

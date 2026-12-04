#!/usr/bin/env node
/**
 * LongTail Sentinel — Zero-Dependency Model Context Protocol (MCP) JSON-RPC 2.0 Stdio Server.
 * Allows Claude Desktop, Cursor, or Solana Agent Kit to invoke deterministic, data-grounded
 * Solana long-tail liquidity risk & AMM slippage guardrails backed by CoinGecko + GeckoTerminal.
 */

import readline from 'node:readline';
import { getRuntimeConfig, readLocalSnapshot } from './env.mjs';
import { CoinGeckoSentinelClient } from '../docs/js/coingecko_client.mjs';
import { runAutonomousTriage } from '../docs/js/agent_triage.mjs';
import { computeMultiHopImpact, computeMaxSafeOrder } from '../docs/js/risk_engine.mjs';

const cfg = getRuntimeConfig();
const client = new CoinGeckoSentinelClient({
  apiKey: cfg.apiKey,
  apiTier: cfg.apiTier,
  cacheTtlMs: cfg.cacheTtlMs,
  snapshotLoader: readLocalSnapshot,
});

const TOOLS = [
  {
    name: 'audit_solana_pool',
    description:
      'Audit a Solana token mint, pool address, or symbol using live CoinGecko/GeckoTerminal telemetry. Returns 6-factor fragility score (0-100), exact AMM slippage curve, TWAP plan, and TRADE / SPLIT-ROUTE / AVOID verdict.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Solana SPL token mint, pool address, or ticker symbol' },
        orderUsd: { type: 'number', description: 'Intended swap size in USD (default 5000)' },
        maxSlippagePct: { type: 'number', description: 'Max acceptable pure price impact % (default 1.0)' },
        policy: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
        offline: { type: 'boolean', description: 'Use local cached snapshot instead of live network calls' },
      },
      required: ['query'],
    },
  },
  {
    name: 'scout_longtail_pools',
    description:
      'Scan trending or newly launched Solana DEX pools via GeckoTerminal and return ranked fragility & max safe order sizing.',
    inputSchema: {
      type: 'object',
      properties: {
        feed: { type: 'string', enum: ['trending', 'new'] },
        limit: { type: 'number', description: 'Max pools to return (1-20, default 8)' },
        orderUsd: { type: 'number', description: 'Benchmark order size USD (default 5000)' },
        policy: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
      },
    },
  },
  {
    name: 'compute_amm_slippage',
    description:
      'Compute exact constant-product AMM price impact, total execution cost, 2-hop SOL->USDC cost, and max safe order size for a given reserve.',
    inputSchema: {
      type: 'object',
      properties: {
        orderUsd: { type: 'number' },
        reserveUsd: { type: 'number' },
        feeRate: { type: 'number' },
        maxSlippagePct: { type: 'number' },
        quoteSymbol: { type: 'string' },
      },
      required: ['orderUsd', 'reserveUsd'],
    },
  },
];

async function handleToolCall(name, args = {}) {
  if (name === 'compute_amm_slippage') {
    const impact = computeMultiHopImpact(args.orderUsd, args.reserveUsd, args.feeRate ?? 0.0025, args.quoteSymbol ?? 'SOL');
    const maxSafeOrderUsd = computeMaxSafeOrder(args.reserveUsd, args.maxSlippagePct ?? 1.0, args.feeRate ?? 0.0025);
    return { ...impact, maxSafeOrderUsd };
  }

  if (name === 'scout_longtail_pools') {
    const bundle = await client.fetchMarketBundle({ preferLive: !args.offline, politeDelayMs: 400 });
    const pools = (args.feed === 'new' ? bundle.newPools : bundle.trendingPools).slice(
      0,
      Math.max(1, Math.min(20, Number(args.limit || 8)))
    );
    return {
      mode: bundle.mode,
      capturedAt: bundle.capturedAt,
      attribution: 'Data provided by CoinGecko API & GeckoTerminal',
      pools: pools.map((p) => {
        const rep = runAutonomousTriage(p, {
          orderUsd: args.orderUsd ?? 5000,
          policy: args.policy ?? 'balanced',
          ohlcv: bundle.ohlcvByPool?.[p.poolAddress],
        });
        return {
          pair: p.name,
          dex: p.dexName,
          poolAddress: p.poolAddress,
          baseMint: p.baseMint,
          reserveUsd: p.reserveUsd,
          fragilityScore: rep.fragility.fragilityScore,
          verdict: rep.verdict,
          maxSafeOrderUsd: rep.twap.maxSafeSingleOrderUsd,
        };
      }),
    };
  }

  if (name === 'audit_solana_pool') {
    const snap = await readLocalSnapshot().catch(() => null);
    const localPools = [...(snap?.trendingPools || []), ...(snap?.newPools || [])];
    const { pool, source } = await client.lookupSolanaPool(args.query, {
      localPools,
      preferLive: !args.offline,
    });
    const ohlcv = await client.fetchPoolOhlcv(pool.poolAddress, { preferLive: !args.offline });
    const report = runAutonomousTriage(pool, {
      orderUsd: args.orderUsd ?? 5000,
      maxSlippagePct: args.maxSlippagePct ?? 1.0,
      policy: args.policy ?? 'balanced',
      ohlcv,
    });
    return { ...report, lookupSource: source };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function writeResponse(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

export async function processJsonRpcRequest(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'longtail-sentinel-mcp', version: '1.0.0' },
      },
    };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    try {
      const data = await handleToolCall(params?.name, params?.arguments || {});
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Guardrail tool error: ${err.message}` }],
        },
      };
    }
  }
  if (method === 'notifications/initialized') {
    return null;
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('mcp_server.mjs')) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await processJsonRpcRequest(req);
      if (res) writeResponse(res);
    } catch (err) {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
    }
  });
}

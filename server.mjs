/**
 * LongTail Sentinel Local Server (Zero Dependencies, Node 24).
 * Serves static docs/ terminal UI on PORT (default 4740) and exposes optional
 * server-side CoinGecko/GeckoTerminal proxy endpoints when COINGECKO_API_KEY is configured in .env.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { getRuntimeConfig, DOCS_DIR, readLocalSnapshot } from './src/env.mjs';
import { CoinGeckoSentinelClient } from './docs/js/coingecko_client.mjs';
import { runAutonomousTriage } from './docs/js/agent_triage.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

const cfg = getRuntimeConfig();
const client = new CoinGeckoSentinelClient({
  apiKey: cfg.apiKey,
  apiTier: cfg.apiTier,
  cacheTtlMs: cfg.cacheTtlMs,
  snapshotLoader: readLocalSnapshot,
});

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleApi(reqUrl, res) {
  if (reqUrl.pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'longtail-sentinel',
      version: '1.0.0',
      apiTier: cfg.apiTier,
      hasServerKey: Boolean(cfg.apiKey),
      timestamp: new Date().toISOString(),
    });
  }

  if (reqUrl.pathname === '/api/bundle') {
    const live = reqUrl.searchParams.get('live') !== '0';
    const bundle = await client.fetchMarketBundle({ preferLive: live, politeDelayMs: 350 });
    return sendJson(res, 200, bundle);
  }

  if (reqUrl.pathname === '/api/audit') {
    const q = reqUrl.searchParams.get('q') || '';
    const orderUsd = Number(reqUrl.searchParams.get('order') || 5000);
    const maxSlippagePct = Number(reqUrl.searchParams.get('maxSlippage') || 1.0);
    const policy = reqUrl.searchParams.get('policy') || 'balanced';
    const live = reqUrl.searchParams.get('live') !== '0';

    if (!q.trim()) {
      return sendJson(res, 400, { error: 'Missing query parameter ?q=<mint|pool|symbol>' });
    }
    try {
      const snap = await readLocalSnapshot().catch(() => null);
      const localPools = [...(snap?.trendingPools || []), ...(snap?.newPools || [])];
      const { pool, source } = await client.lookupSolanaPool(q, { localPools, preferLive: live });
      const ohlcv = await client.fetchPoolOhlcv(pool.poolAddress, { preferLive: live });
      const report = runAutonomousTriage(pool, { orderUsd, maxSlippagePct, policy, ohlcv });
      return sendJson(res, 200, { ...report, lookupSource: source });
    } catch (err) {
      return sendJson(res, 404, { error: err.message });
    }
  }

  return sendJson(res, 404, { error: 'Unknown API endpoint' });
}

function serveStatic(reqUrl, res) {
  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/' || relPath === '') relPath = '/index.html';

  const safePath = path.normalize(path.join(DOCS_DIR, relPath));
  if (!safePath.startsWith(DOCS_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.json' ? 'no-cache' : 'public, max-age=60',
    });
    fs.createReadStream(safePath).pipe(res);
  });
}

export function createSentinelServer() {
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      if (reqUrl.pathname.startsWith('/api/')) {
        await handleApi(reqUrl, res);
        return;
      }
      serveStatic(reqUrl, res);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.mjs')) {
  const server = createSentinelServer();
  server.listen(cfg.port, '127.0.0.1', () => {
    console.log(`LongTail Sentinel Terminal listening at http://127.0.0.1:${cfg.port}/`);
    console.log(`CoinGecko API Tier: ${cfg.apiTier.toUpperCase()} (${cfg.apiKey ? 'key configured' : 'public keyless + snapshot fallback'})`);
  });
}

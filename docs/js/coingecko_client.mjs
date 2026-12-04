/**
 * LongTail Sentinel — Live CoinGecko API v3 & GeckoTerminal On-Chain API v2 Client.
 * Supports zero-key public access, optional Demo/Pro Analyst API key, rate-limit-aware caching,
 * and seamless timestamped snapshot fallback. Zero external dependencies.
 */

import { isValidSolanaAddress, safeNum } from './formatters.mjs';
import { inferDexFeeRate } from './risk_engine.mjs';

const PUBLIC_CG_BASE = 'https://api.coingecko.com/api/v3';
const PRO_CG_BASE = 'https://pro-api.coingecko.com/api/v3';
const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';

/**
 * Normalizes a GeckoTerminal JSON:API pool item + included lookup table into a flat pool telemetry object.
 */
export function normalizeGeckoTerminalPool(item, includedMap = new Map(), feedTag = 'live') {
  if (!item || !item.attributes) return null;
  const a = item.attributes;
  const rel = item.relationships || {};

  const baseTokenId = rel.base_token?.data?.id || '';
  const quoteTokenId = rel.quote_token?.data?.id || '';
  const dexRelId = rel.dex?.data?.id || '';

  const baseIncluded = includedMap.get(baseTokenId)?.attributes || {};
  const quoteIncluded = includedMap.get(quoteTokenId)?.attributes || {};
  const dexIncluded = includedMap.get(dexRelId)?.attributes || {};

  const baseMint = baseIncluded.address || baseTokenId.replace(/^solana_/, '') || '';
  const quoteMint = quoteIncluded.address || quoteTokenId.replace(/^solana_/, '') || '';

  const name = a.name || `${baseIncluded.symbol || 'TOKEN'} / ${quoteIncluded.symbol || 'SOL'}`;
  const parts = name.split('/').map((s) => s.trim());
  const baseSymbol = baseIncluded.symbol || parts[0] || 'UNKNOWN';
  const quoteSymbol = quoteIncluded.symbol || parts[1] || 'SOL';

  const tx = a.transactions || {};
  const vol = a.volume_usd || {};
  const chg = a.price_change_percentage || {};

  const txH1Raw = tx.h1 || {};
  const txH24Raw = tx.h24 || {};

  const dexId = dexRelId || 'solana-dex';
  const dexName = dexIncluded.name || dexId;

  return {
    id: item.id || `solana_${a.address}`,
    network: 'solana',
    poolAddress: a.address || '',
    name,
    baseSymbol,
    baseName: baseIncluded.name || baseSymbol,
    baseMint,
    baseImageUrl: baseIncluded.image_url || '',
    coingeckoCoinId: baseIncluded.coingecko_coin_id || null,
    quoteSymbol,
    quoteMint,
    dexId,
    dexName,
    feeRate: inferDexFeeRate(dexId),
    createdAt: a.pool_created_at || null,
    priceUsd: safeNum(a.base_token_price_usd, 0),
    quotePriceUsd: safeNum(a.quote_token_price_usd, 0),
    reserveUsd: safeNum(a.reserve_in_usd, 0),
    fdvUsd: safeNum(a.fdv_usd, 0),
    marketCapUsd: safeNum(a.market_cap_usd, 0),
    volume1hUsd: safeNum(vol.h1, 0),
    volume6hUsd: safeNum(vol.h6, 0),
    volume24hUsd: safeNum(vol.h24, 0),
    priceChangeM5: safeNum(chg.m5, 0),
    priceChangeH1: safeNum(chg.h1, 0),
    priceChangeH6: safeNum(chg.h6, 0),
    priceChangeH24: safeNum(chg.h24, 0),
    txH1: {
      buys: safeNum(txH1Raw.buys, 0),
      sells: safeNum(txH1Raw.sells, 0),
      buyers: safeNum(txH1Raw.buyers, 0),
      sellers: safeNum(txH1Raw.sellers, 0),
      uniqueTraders: safeNum(txH1Raw.unique_traders, 0),
    },
    txH24: {
      buys: safeNum(txH24Raw.buys, 0),
      sells: safeNum(txH24Raw.sells, 0),
      buyers: safeNum(txH24Raw.buyers, 0),
      sellers: safeNum(txH24Raw.sellers, 0),
      uniqueTraders: safeNum(txH24Raw.unique_traders, 0),
    },
    feedTag,
    sourceEndpoint: `/networks/solana/pools/${a.address || ''}`,
  };
}

/**
 * Parses a GeckoTerminal JSON:API list or single-pool response into normalized pool objects.
 */
export function parseGeckoTerminalResponse(payload, feedTag = 'live') {
  if (!payload || !payload.data) return [];
  const includedMap = new Map();
  if (Array.isArray(payload.included)) {
    for (const inc of payload.included) {
      if (inc?.id) includedMap.set(inc.id, inc);
    }
  }
  const list = Array.isArray(payload.data) ? payload.data : [payload.data];
  return list
    .map((item) => normalizeGeckoTerminalPool(item, includedMap, feedTag))
    .filter((p) => p && p.poolAddress);
}

/**
 * Normalizes CoinGecko /global response.
 */
export function parseCoinGeckoGlobal(payload) {
  const d = payload?.data;
  if (!d) return null;
  return {
    activeCryptocurrencies: safeNum(d.active_cryptocurrencies, 0),
    markets: safeNum(d.markets, 0),
    totalMarketCapUsd: safeNum(d.total_market_cap?.usd, 0),
    totalVolume24hUsd: safeNum(d.total_volume?.usd, 0),
    btcDominancePct: Number(safeNum(d.market_cap_percentage?.btc, 0).toFixed(2)),
    ethDominancePct: Number(safeNum(d.market_cap_percentage?.eth, 0).toFixed(2)),
    solDominancePct: Number(safeNum(d.market_cap_percentage?.sol, 0).toFixed(2)),
    marketCapChange24hPct: Number(safeNum(d.market_cap_change_percentage_24h_usd, 0).toFixed(2)),
    updatedAt: d.updated_at ? new Date(d.updated_at * 1000).toISOString() : new Date().toISOString(),
  };
}

/**
 * Normalizes CoinGecko /coins/markets?category=solana-ecosystem response.
 */
export function parseSolanaMarkets(list) {
  if (!Array.isArray(list)) return [];
  return list.map((c) => ({
    id: c.id,
    symbol: String(c.symbol || '').toUpperCase(),
    name: c.name || c.symbol,
    priceUsd: safeNum(c.current_price, 0),
    marketCapUsd: safeNum(c.market_cap, 0),
    fdvUsd: safeNum(c.fully_diluted_valuation, 0),
    volume24hUsd: safeNum(c.total_volume, 0),
    priceChange1hPct: Number(safeNum(c.price_change_percentage_1h_in_currency, 0).toFixed(2)),
    priceChange24hPct: Number(safeNum(c.price_change_percentage_24h, 0).toFixed(2)),
    priceChange7dPct: Number(safeNum(c.price_change_percentage_7d_in_currency, 0).toFixed(2)),
    marketCapRank: safeNum(c.market_cap_rank, 0),
  }));
}

/**
 * Normalizes CoinGecko /search/trending response.
 */
export function parseCoinGeckoTrending(payload) {
  const coins = payload?.coins;
  if (!Array.isArray(coins)) return [];
  return coins.slice(0, 12).map((entry) => {
    const c = entry.item || {};
    return {
      id: c.id || '',
      symbol: String(c.symbol || '').toUpperCase(),
      name: c.name || '',
      marketCapRank: safeNum(c.market_cap_rank, 0),
      priceUsd: safeNum(c.data?.price, 0),
      priceChange24hPct: Number(safeNum(c.data?.price_change_percentage_24h?.usd, 0).toFixed(2)),
    };
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CoinGeckoSentinelClient {
  constructor(options = {}) {
    this.apiKey = options.apiKey || '';
    this.apiTier = options.apiTier || (this.apiKey ? 'demo' : 'public');
    this.cacheTtlMs = options.cacheTtlMs ?? 90_000;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.snapshotLoader = options.snapshotLoader || null;
    this.cache = new Map();
    this.lastRateLimitAt = 0;
  }

  setCredentials(apiKey = '', apiTier = 'public') {
    this.apiKey = String(apiKey || '').trim();
    this.apiTier = this.apiKey ? (apiTier === 'pro' ? 'pro' : 'demo') : 'public';
    this.cache.clear();
  }

  _cgBase() {
    return this.apiKey && this.apiTier === 'pro' ? PRO_CG_BASE : PUBLIC_CG_BASE;
  }

  _cgHeaders() {
    const h = { Accept: 'application/json' };
    if (this.apiKey) {
      h[this.apiTier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = this.apiKey;
    }
    return h;
  }

  _onchainBaseAndHeaders() {
    // CoinGecko Analyst/Pro API keys unlock https://pro-api.coingecko.com/api/v3/onchain/... (500 RPM)
    if (this.apiKey && this.apiTier === 'pro') {
      return {
        base: `${PRO_CG_BASE}/onchain`,
        headers: { Accept: 'application/json', 'x-cg-pro-api-key': this.apiKey },
      };
    }
    return {
      base: GECKOTERMINAL_BASE,
      headers: { Accept: 'application/json' },
    };
  }

  async _fetchJson(url, headers = {}, timeoutMs = 12_000) {
    const cached = this.cache.get(url);
    if (cached && Date.now() - cached.ts < this.cacheTtlMs) {
      return { data: cached.data, fromCache: true };
    }

    if (!this.fetchImpl) {
      throw new Error('Fetch API unavailable in runtime');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, { headers, signal: controller.signal });
      if (res.status === 429) {
        this.lastRateLimitAt = Date.now();
        const err = new Error('HTTP 429 Rate Limit');
        err.status = 429;
        throw err;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} on ${url}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      this.cache.set(url, { data, ts: Date.now() });
      return { data, fromCache: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async loadSnapshot() {
    if (this._snapshotCache) return this._snapshotCache;
    if (this.snapshotLoader) {
      this._snapshotCache = await this.snapshotLoader();
      return this._snapshotCache;
    }
    throw new Error('No snapshotLoader configured');
  }

  /**
   * Fetches complete live Solana + CoinGecko dashboard bundle with polite staggering to avoid 429 bursts.
   * Gracefully falls back per-section to timestamped real snapshot if rate-limited or offline.
   */
  async fetchMarketBundle({ preferLive = true, politeDelayMs = 250 } = {}) {
    let snapshot = null;
    try {
      snapshot = await this.loadSnapshot();
    } catch {
      snapshot = null;
    }

    if (!preferLive && snapshot) {
      return {
        ...snapshot,
        mode: 'snapshot',
        liveStatus: 'SNAPSHOT',
        notice: `Loaded real CoinGecko/GeckoTerminal snapshot (${snapshot.capturedAt}). Click Refresh Live to query live APIs.`,
      };
    }

    const { base: ocBase, headers: ocHeaders } = this._onchainBaseAndHeaders();
    const cgBase = this._cgBase();
    const cgHeaders = this._cgHeaders();

    let trendingPools = [];
    let newPools = [];
    let globalStats = null;
    let solanaMarkets = [];
    let cgTrending = [];
    let liveHits = 0;
    let rateLimited = false;

    const tryStep = async (fn) => {
      try {
        const out = await fn();
        liveHits++;
        return out;
      } catch (err) {
        if (err?.status === 429) rateLimited = true;
        return null;
      }
    };

    const gtTrendingRaw = await tryStep(() =>
      this._fetchJson(`${ocBase}/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1`, ocHeaders)
    );
    if (gtTrendingRaw?.data) {
      trendingPools = parseGeckoTerminalResponse(gtTrendingRaw.data, 'trending');
    }
    if (politeDelayMs > 0) await delay(politeDelayMs);

    const gtNewRaw = await tryStep(() =>
      this._fetchJson(`${ocBase}/networks/solana/new_pools?include=base_token,quote_token,dex&page=1`, ocHeaders)
    );
    if (gtNewRaw?.data) {
      newPools = parseGeckoTerminalResponse(gtNewRaw.data, 'new');
    }
    if (politeDelayMs > 0) await delay(politeDelayMs);

    const cgGlobalRaw = await tryStep(() => this._fetchJson(`${cgBase}/global`, cgHeaders));
    if (cgGlobalRaw?.data) {
      globalStats = parseCoinGeckoGlobal(cgGlobalRaw.data);
    }
    if (politeDelayMs > 0) await delay(politeDelayMs);

    const cgSolRaw = await tryStep(() =>
      this._fetchJson(
        `${cgBase}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=volume_desc&per_page=15&page=1&sparkline=false&price_change_percentage=1h,24h,7d`,
        cgHeaders
      )
    );
    if (cgSolRaw?.data) {
      solanaMarkets = parseSolanaMarkets(cgSolRaw.data);
    }

    const cgTrendRaw = await tryStep(() => this._fetchJson(`${cgBase}/search/trending`, cgHeaders));
    if (cgTrendRaw?.data) {
      cgTrending = parseCoinGeckoTrending(cgTrendRaw.data);
    }

    // Merge snapshot fallbacks for any endpoint that failed or hit 429
    if (!trendingPools.length && snapshot?.trendingPools?.length) trendingPools = snapshot.trendingPools;
    if (!newPools.length && snapshot?.newPools?.length) newPools = snapshot.newPools;
    if (!globalStats && snapshot?.global) globalStats = snapshot.global;
    if (!solanaMarkets.length && snapshot?.solanaMarkets?.length) solanaMarkets = snapshot.solanaMarkets;
    if (!cgTrending.length && snapshot?.cgTrending?.length) cgTrending = snapshot.cgTrending;

    const mode = liveHits >= 3 ? 'live' : liveHits > 0 ? 'hybrid' : 'snapshot';
    const capturedAt = liveHits > 0 ? new Date().toISOString() : snapshot?.capturedAt || new Date().toISOString();

    return {
      capturedAt,
      mode,
      liveStatus: mode === 'live' ? 'LIVE' : mode === 'hybrid' ? 'HYBRID' : 'SNAPSHOT',
      apiTier: this.apiTier,
      rateLimited,
      notice:
        mode === 'live'
          ? `Live CoinGecko v3 + GeckoTerminal v2 telemetry (${this.apiTier.toUpperCase()} tier)`
          : mode === 'hybrid'
            ? `Hybrid live + cached snapshot (rate-limit guard active)`
            : `Cached real snapshot (${capturedAt}) — live API rate-limited or offline`,
      global: globalStats,
      solanaMarkets,
      cgTrending,
      trendingPools,
      newPools,
      ohlcvByPool: snapshot?.ohlcvByPool || {},
    };
  }

  /**
   * Fetches 24h hourly OHLCV candles for a Solana pool address with snapshot fallback.
   */
  async fetchPoolOhlcv(poolAddress, { preferLive = true } = {}) {
    if (!poolAddress) return [];
    let snapshot = null;
    try {
      snapshot = await this.loadSnapshot();
    } catch {
      snapshot = null;
    }

    if (preferLive) {
      try {
        const { base: ocBase, headers: ocHeaders } = this._onchainBaseAndHeaders();
        const { data } = await this._fetchJson(
          `${ocBase}/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/hour?aggregate=1&limit=24`,
          ocHeaders
        );
        const list = data?.data?.attributes?.ohlcv_list;
        if (Array.isArray(list) && list.length > 0) return list;
      } catch {
        // fall through to cached OHLCV if available
      }
    }
    return snapshot?.ohlcvByPool?.[poolAddress] || [];
  }

  /**
   * Resolves ANY user-entered Solana token mint, Solana pool address, or ticker/symbol
   * against live GeckoTerminal API (with local loaded-pool fallback if rate-limited).
   */
  async lookupSolanaPool(query, { localPools = [], preferLive = true } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new Error('Enter a Solana token mint, pool address, or symbol');

    const qLower = q.toLowerCase();
    const localMatch = localPools.find(
      (p) =>
        p.poolAddress.toLowerCase() === qLower ||
        p.baseMint.toLowerCase() === qLower ||
        p.baseSymbol.toLowerCase() === qLower ||
        p.name.toLowerCase().includes(qLower)
    );

    if (!preferLive) {
      if (localMatch) return { pool: localMatch, source: 'snapshot' };
      throw new Error(`Pool or token "${q}" not found in offline snapshot`);
    }

    const { base: ocBase, headers: ocHeaders } = this._onchainBaseAndHeaders();

    if (isValidSolanaAddress(q)) {
      // 1) Try as SPL token mint -> highest-liquidity pool first
      try {
        const { data } = await this._fetchJson(
          `${ocBase}/networks/solana/tokens/${q}/pools?include=base_token,quote_token,dex&page=1`,
          ocHeaders
        );
        const pools = parseGeckoTerminalResponse(data, 'lookup');
        if (pools.length > 0) {
          pools.sort((a, b) => b.reserveUsd - a.reserveUsd);
          return { pool: pools[0], alternatives: pools.slice(1, 5), source: 'live-token-pools' };
        }
      } catch {
        // continue to direct pool check
      }

      // 2) Try as direct Solana DEX pool address
      try {
        const { data } = await this._fetchJson(
          `${ocBase}/networks/solana/pools/${q}?include=base_token,quote_token,dex`,
          ocHeaders
        );
        const pools = parseGeckoTerminalResponse(data, 'lookup');
        if (pools.length > 0) {
          return { pool: pools[0], alternatives: [], source: 'live-pool-address' };
        }
      } catch {
        // fall back to local match
      }
    } else {
      // Symbol or name search
      try {
        const { data } = await this._fetchJson(
          `${ocBase}/search/pools?query=${encodeURIComponent(q)}&network=solana&include=base_token,quote_token,dex&page=1`,
          ocHeaders
        );
        const pools = parseGeckoTerminalResponse(data, 'search');
        if (pools.length > 0) {
          pools.sort((a, b) => b.reserveUsd - a.reserveUsd);
          return { pool: pools[0], alternatives: pools.slice(1, 5), source: 'live-search' };
        }
      } catch {
        // fall back to local match
      }
    }

    if (localMatch) {
      return { pool: localMatch, alternatives: [], source: 'cached-match' };
    }

    throw new Error(`Unable to resolve Solana pool or mint for "${q}" (try an exact SPL mint address or select a live pool).`);
  }
}

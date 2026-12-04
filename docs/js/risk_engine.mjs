/**
 * LongTail Sentinel — Deterministic 6-Factor Liquidity Fragility & Constant-Product AMM Execution Engine.
 * Zero mock math. Every metric derives transparently from live CoinGecko v3 + GeckoTerminal v2 pool telemetry.
 */

import { clamp, safeNum, formatUsd, formatPct, formatAgeHours } from './formatters.mjs';

export const DEFAULT_ORDER_LADDER_USD = [1000, 5000, 10000, 25000, 50000, 100000];

export const PILLAR_WEIGHTS = Object.freeze({
  liquidityToFdv: 0.22,
  turnoverHealth: 0.16,
  orderflowBalance: 0.16,
  poolMaturity: 0.14,
  slippageDepth: 0.18,
  momentumDivergence: 0.14,
});

const DEEP_SOL_USDC_RESERVE_USD = 50_000_000;
const DEEP_SOL_USDC_FEE = 0.0005;

/**
 * Infers baseline swap fee rate from Solana DEX venue identifier.
 */
export function inferDexFeeRate(dexId = '') {
  const d = String(dexId || '').toLowerCase();
  if (d.includes('clmm') || d.includes('whirlpool') || d.includes('dlmm')) return 0.0025;
  if (d.includes('raydium') || d.includes('orca') || d.includes('meteora')) return 0.0025;
  if (d.includes('pump')) return 0.0025;
  if (d.includes('lifinity') || d.includes('phoenix')) return 0.0015;
  return 0.003;
}

/**
 * Exact constant-product AMM single-hop trade impact:
 * Two-sided symmetric USD pool: x = y = reserveUsd / 2, invariant k = x * y.
 * Effective input after pool fee f: dxEff = dx * (1 - f).
 * Output received: dy = (y * dxEff) / (x + dxEff).
 * Pure price impact: dxEff / (x + dxEff).
 * Total execution cost (price impact + fee): 1 - (dy / dx).
 */
export function computeSingleHopImpact(orderUsd, reserveUsd, feeRate = 0.0025) {
  const dx = safeNum(orderUsd, 0);
  const reserve = safeNum(reserveUsd, 0);
  const f = clamp(safeNum(feeRate, 0.0025), 0, 0.1);

  if (dx <= 0) {
    return {
      orderUsd: 0,
      outputUsd: 0,
      priceImpactPct: 0,
      feePct: f * 100,
      totalCostPct: 0,
      executionCostUsd: 0,
      effectivePriceMultiplier: 1,
    };
  }
  if (reserve <= 0) {
    return {
      orderUsd: dx,
      outputUsd: 0,
      priceImpactPct: 100,
      feePct: f * 100,
      totalCostPct: 100,
      executionCostUsd: dx,
      effectivePriceMultiplier: Infinity,
    };
  }

  const sideReserve = reserve / 2;
  const dxEff = dx * (1 - f);
  const dy = (sideReserve * dxEff) / (sideReserve + dxEff);
  const priceImpactPct = (dxEff / (sideReserve + dxEff)) * 100;
  const totalCostPct = (1 - dy / dx) * 100;
  const executionCostUsd = Math.max(0, dx - dy);
  const effectivePriceMultiplier = dy > 0 ? dx / dy : Infinity;

  return {
    orderUsd: dx,
    outputUsd: dy,
    priceImpactPct: Number(priceImpactPct.toFixed(4)),
    feePct: Number((f * 100).toFixed(4)),
    totalCostPct: Number(totalCostPct.toFixed(4)),
    executionCostUsd: Number(executionCostUsd.toFixed(2)),
    effectivePriceMultiplier: Number(effectivePriceMultiplier.toFixed(6)),
  };
}

/**
 * Multi-hop route impact: if quote asset is already USDC/USDT, direct 1-hop.
 * Otherwise models Hop 1 (Token/SOL pool) + Hop 2 (deep SOL/USDC pool).
 */
export function computeMultiHopImpact(orderUsd, reserveUsd, feeRate = 0.0025, quoteSymbol = 'SOL') {
  const hop1 = computeSingleHopImpact(orderUsd, reserveUsd, feeRate);
  const q = String(quoteSymbol || '').toUpperCase();
  const isStableQuote = q === 'USDC' || q === 'USDT' || q === 'USDS' || q === 'PYUSD';

  if (isStableQuote || hop1.outputUsd <= 0) {
    return {
      ...hop1,
      hops: 1,
      routeLabel: `Direct (${q || 'USD'})`,
      twoHopTotalCostPct: hop1.totalCostPct,
      twoHopExecutionCostUsd: hop1.executionCostUsd,
    };
  }

  const hop2 = computeSingleHopImpact(hop1.outputUsd, DEEP_SOL_USDC_RESERVE_USD, DEEP_SOL_USDC_FEE);
  const netOut = hop2.outputUsd;
  const twoHopTotalCostPct = orderUsd > 0 ? (1 - netOut / orderUsd) * 100 : 0;
  const twoHopExecutionCostUsd = Math.max(0, orderUsd - netOut);

  return {
    ...hop1,
    hops: 2,
    routeLabel: `2-Hop (Token -> ${q} -> USDC)`,
    twoHopOutputUsd: Number(netOut.toFixed(2)),
    twoHopTotalCostPct: Number(twoHopTotalCostPct.toFixed(4)),
    twoHopExecutionCostUsd: Number(twoHopExecutionCostUsd.toFixed(2)),
  };
}

/**
 * Exact closed-form maximum single order size keeping pure AMM price impact <= maxImpactPct:
 * dxEff / (x + dxEff) = tau  =>  dx = (x * tau) / ((1 - tau) * (1 - f))
 */
export function computeMaxSafeOrder(reserveUsd, maxImpactPct = 1.0, feeRate = 0.0025) {
  const reserve = safeNum(reserveUsd, 0);
  if (reserve <= 0) return 0;
  const tau = clamp(safeNum(maxImpactPct, 1.0) / 100, 0.0001, 0.95);
  const f = clamp(safeNum(feeRate, 0.0025), 0, 0.1);
  const sideReserve = reserve / 2;
  const maxOrder = (sideReserve * tau) / ((1 - tau) * (1 - f));
  return Number(maxOrder.toFixed(2));
}

/**
 * Generates slippage impact curve across standard institutional order ladder + optional custom order size.
 */
export function computeSlippageCurve(pool, customOrderUsd = null, ladder = DEFAULT_ORDER_LADDER_USD) {
  const reserveUsd = safeNum(pool?.reserveUsd, 0);
  const feeRate = pool?.feeRate ?? inferDexFeeRate(pool?.dexId);
  const quoteSymbol = pool?.quoteSymbol || 'SOL';

  const sizes = [...ladder];
  if (Number.isFinite(customOrderUsd) && customOrderUsd > 0 && !sizes.includes(customOrderUsd)) {
    sizes.push(customOrderUsd);
    sizes.sort((a, b) => a - b);
  }

  return sizes.map((size) => computeMultiHopImpact(size, reserveUsd, feeRate, quoteSymbol));
}

/**
 * Interactive TWAP execution slice calculator.
 * Splits orders exceeding the max safe single clip into disciplined child slices,
 * estimating replenishment-adjusted impact savings versus a lump-sum market order.
 */
export function computeTwapPlan(pool, orderUsd = 5000, maxSlippagePct = 1.0) {
  const targetUsd = Math.max(0, safeNum(orderUsd, 5000));
  const capPct = clamp(safeNum(maxSlippagePct, 1.0), 0.1, 25);
  const reserveUsd = safeNum(pool?.reserveUsd, 0);
  const feeRate = pool?.feeRate ?? inferDexFeeRate(pool?.dexId);
  const vol24h = safeNum(pool?.volume24hUsd, 0);
  const h1Txs = safeNum(pool?.txH1?.buys, 0) + safeNum(pool?.txH1?.sells, 0);

  const singleShot = computeMultiHopImpact(targetUsd, reserveUsd, feeRate, pool?.quoteSymbol);
  const maxSafeSingleOrderUsd = computeMaxSafeOrder(reserveUsd, capPct, feeRate);

  if (targetUsd <= 0 || reserveUsd <= 0 || maxSafeSingleOrderUsd <= 0) {
    return {
      orderUsd: targetUsd,
      maxSlippagePct: capPct,
      maxSafeSingleOrderUsd: 0,
      needsSplit: true,
      slices: 0,
      sliceSizeUsd: 0,
      intervalMinutes: 0,
      totalDurationMinutes: 0,
      singleShotImpactPct: singleShot.priceImpactPct,
      singleShotCostUsd: singleShot.executionCostUsd,
      perSliceImpactPct: 100,
      estimatedTwapCostUsd: targetUsd,
      estimatedSavingsUsd: 0,
      estimatedSavingsBps: 0,
      replenishmentFactor: 0,
      volumeSharePct: 100,
    };
  }

  const rawSlices = Math.max(1, Math.ceil(targetUsd / maxSafeSingleOrderUsd));
  const slices = Math.min(rawSlices, 60); // cap display/operational slices at 60
  const sliceSizeUsd = targetUsd / slices;
  const perSlice = computeSingleHopImpact(sliceSizeUsd, reserveUsd, feeRate);

  // Arbitrageur replenishment efficiency scales with natural pool turnover (capped conservatively at 0.72)
  const turnover = reserveUsd > 0 ? vol24h / reserveUsd : 0;
  const replenishmentFactor = Number(clamp(0.25 + Math.log10(1 + turnover) * 0.35, 0.25, 0.72).toFixed(2));

  // Blended TWAP execution impact: full arbitrage replenishment gives perSlice impact,
  // zero replenishment degrades toward single-shot impact.
  const blendedImpactPct =
    slices === 1
      ? singleShot.priceImpactPct
      : perSlice.priceImpactPct * replenishmentFactor +
        singleShot.priceImpactPct * (1 - replenishmentFactor);

  const estimatedTwapCostPct = Math.min(100, blendedImpactPct + feeRate * 100);
  const estimatedTwapCostUsd = (targetUsd * estimatedTwapCostPct) / 100;
  const estimatedSavingsUsd = Math.max(0, singleShot.executionCostUsd - estimatedTwapCostUsd);
  const estimatedSavingsBps = targetUsd > 0 ? (estimatedSavingsUsd / targetUsd) * 10_000 : 0;

  // Recommended interval between slices based on hourly trade velocity
  const intervalMinutes =
    slices === 1
      ? 0
      : h1Txs >= 120
        ? 2
        : h1Txs >= 40
          ? 5
          : h1Txs >= 10
            ? 10
            : 15;

  const volumeSharePct = vol24h > 0 ? (targetUsd / vol24h) * 100 : 100;

  return {
    orderUsd: Number(targetUsd.toFixed(2)),
    maxSlippagePct: capPct,
    maxSafeSingleOrderUsd,
    needsSplit: slices > 1,
    slices,
    sliceSizeUsd: Number(sliceSizeUsd.toFixed(2)),
    intervalMinutes,
    totalDurationMinutes: slices > 1 ? (slices - 1) * intervalMinutes : 0,
    singleShotImpactPct: singleShot.priceImpactPct,
    singleShotTotalCostPct: singleShot.totalCostPct,
    singleShotCostUsd: singleShot.executionCostUsd,
    perSliceImpactPct: perSlice.priceImpactPct,
    blendedTwapImpactPct: Number(blendedImpactPct.toFixed(4)),
    estimatedTwapCostUsd: Number(estimatedTwapCostUsd.toFixed(2)),
    estimatedSavingsUsd: Number(estimatedSavingsUsd.toFixed(2)),
    estimatedSavingsBps: Number(estimatedSavingsBps.toFixed(1)),
    replenishmentFactor,
    volumeSharePct: Number(volumeSharePct.toFixed(2)),
  };
}

/**
 * Computes realized hourly volatility and 24h range from GeckoTerminal OHLCV candle array:
 * Each candle = [unixSec, open, high, low, close, volumeUsd].
 */
export function computeOhlcvMetrics(ohlcvList = []) {
  if (!Array.isArray(ohlcvList) || ohlcvList.length < 2) {
    return {
      candles: 0,
      high24h: 0,
      low24h: 0,
      rangePct: 0,
      hourlyVolPct: 0,
      annualizedVolPct: 0,
      latestClose: 0,
      trendPct: 0,
    };
  }

  // Sort chronologically ascending by timestamp
  const sorted = [...ohlcvList]
    .filter((c) => Array.isArray(c) && c.length >= 5 && safeNum(c[4], 0) > 0)
    .sort((a, b) => safeNum(a[0], 0) - safeNum(b[0], 0));

  if (sorted.length < 2) {
    return {
      candles: sorted.length,
      high24h: 0,
      low24h: 0,
      rangePct: 0,
      hourlyVolPct: 0,
      annualizedVolPct: 0,
      latestClose: sorted[0] ? safeNum(sorted[0][4], 0) : 0,
      trendPct: 0,
    };
  }

  let high24h = -Infinity;
  let low24h = Infinity;
  const logReturns = [];

  for (let i = 0; i < sorted.length; i++) {
    const high = safeNum(sorted[i][2], 0);
    const low = safeNum(sorted[i][3], 0);
    const close = safeNum(sorted[i][4], 0);
    if (high > high24h) high24h = high;
    if (low > 0 && low < low24h) low24h = low;
    if (i > 0) {
      const prevClose = safeNum(sorted[i - 1][4], 0);
      if (prevClose > 0 && close > 0) {
        logReturns.push(Math.log(close / prevClose));
      }
    }
  }

  const mean = logReturns.reduce((acc, r) => acc + r, 0) / Math.max(1, logReturns.length);
  const variance =
    logReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / Math.max(1, logReturns.length - 1);
  const hourlyVolPct = Math.sqrt(Math.max(0, variance)) * 100;
  const annualizedVolPct = hourlyVolPct * Math.sqrt(24 * 365);
  const firstOpen = safeNum(sorted[0][1], safeNum(sorted[0][4], 0));
  const latestClose = safeNum(sorted[sorted.length - 1][4], 0);
  const trendPct = firstOpen > 0 ? ((latestClose - firstOpen) / firstOpen) * 100 : 0;
  const rangePct = low24h > 0 && Number.isFinite(low24h) ? ((high24h - low24h) / low24h) * 100 : 0;

  return {
    candles: sorted.length,
    high24h,
    low24h: Number.isFinite(low24h) ? low24h : 0,
    rangePct: Number(rangePct.toFixed(2)),
    hourlyVolPct: Number(hourlyVolPct.toFixed(2)),
    annualizedVolPct: Number(annualizedVolPct.toFixed(1)),
    latestClose,
    trendPct: Number(trendPct.toFixed(2)),
  };
}

/**
 * 6-Factor Long-Tail Rug & Liquidity Fragility Score (0 = institutional depth/healthy, 100 = extreme rug/fragility risk).
 */
export function evaluatePoolFragility(pool, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const reserveUsd = Math.max(0, safeNum(pool?.reserveUsd, 0));
  const fdvUsd = Math.max(0, safeNum(pool?.fdvUsd, safeNum(pool?.marketCapUsd, 0)));
  const volume24hUsd = Math.max(0, safeNum(pool?.volume24hUsd, 0));
  const feeRate = pool?.feeRate ?? inferDexFeeRate(pool?.dexId);

  const txH1 = pool?.txH1 || { buys: 0, sells: 0, buyers: 0, sellers: 0, uniqueTraders: 0 };
  const txH24 = pool?.txH24 || { buys: 0, sells: 0, buyers: 0, sellers: 0, uniqueTraders: 0 };
  const priceChangeH1 = safeNum(pool?.priceChangeH1, 0);
  const priceChangeH24 = safeNum(pool?.priceChangeH24, 0);

  // --- PILLAR 1: Liquidity-to-FDV Backing & Absolute Depth Floor (22%) ---
  const liqToFdvPct = fdvUsd > 0 ? (reserveUsd / fdvUsd) * 100 : 0;
  let ratioRisk;
  if (fdvUsd <= 0) {
    ratioRisk = 72; // unverified FDV penalty
  } else if (liqToFdvPct >= 20) {
    ratioRisk = 10;
  } else if (liqToFdvPct >= 10) {
    ratioRisk = 22;
  } else if (liqToFdvPct >= 5) {
    ratioRisk = 40;
  } else if (liqToFdvPct >= 2) {
    ratioRisk = 62;
  } else if (liqToFdvPct >= 0.75) {
    ratioRisk = 80;
  } else {
    ratioRisk = 94;
  }

  let depthFloorRisk = 0;
  if (reserveUsd < 5000) depthFloorRisk = 98;
  else if (reserveUsd < 15000) depthFloorRisk = 88;
  else if (reserveUsd < 50000) depthFloorRisk = 70;
  else if (reserveUsd < 150000) depthFloorRisk = 44;
  else if (reserveUsd < 500000) depthFloorRisk = 22;
  else depthFloorRisk = 8;

  const p1Score = Math.round(clamp(ratioRisk * 0.55 + depthFloorRisk * 0.45, 0, 100));
  const p1Evidence =
    fdvUsd > 0
      ? `Reserve ${formatUsd(reserveUsd)} vs FDV ${formatUsd(fdvUsd)} (${liqToFdvPct.toFixed(2)}% backing)`
      : `Reserve ${formatUsd(reserveUsd)}; FDV unreported (+overhang risk)`;

  // --- PILLAR 2: 24h Volume-to-Reserve Turnover & Wash-Trade Anomaly (16%) ---
  const turnover24h = reserveUsd > 0 ? volume24hUsd / reserveUsd : 0;
  let p2Score;
  let p2Note;
  if (reserveUsd <= 0 || volume24hUsd <= 0) {
    p2Score = 90;
    p2Note = 'Zero active 24h DEX volume';
  } else if (turnover24h < 0.05) {
    p2Score = 76;
    p2Note = 'Dormant / zombie liquidity';
  } else if (turnover24h < 0.25) {
    p2Score = 44;
    p2Note = 'Low trading velocity';
  } else if (turnover24h <= 6.0) {
    p2Score = 16;
    p2Note = 'Healthy organic DEX turnover';
  } else if (turnover24h <= 18.0) {
    p2Score = 42;
    p2Note = 'Elevated speculative churn';
  } else if (turnover24h <= 50.0) {
    p2Score = 72;
    p2Note = 'Hyper-churn / bot wash anomaly';
  } else {
    p2Score = 92;
    p2Note = 'Extreme synthetic/wash turnover';
  }
  const p2Evidence = `${turnover24h.toFixed(2)}x Vol/Liq (${formatUsd(volume24hUsd)} / ${formatUsd(reserveUsd)}) — ${p2Note}`;

  // --- PILLAR 3: Buy/Sell Orderflow Imbalance & Bot Repetition (16%) ---
  const h1Total = safeNum(txH1.buys, 0) + safeNum(txH1.sells, 0);
  const h24Total = safeNum(txH24.buys, 0) + safeNum(txH24.sells, 0);
  const h1BuyRatio = h1Total > 0 ? safeNum(txH1.buys, 0) / h1Total : 0.5;
  const h24BuyRatio = h24Total > 0 ? safeNum(txH24.buys, 0) / h24Total : 0.5;
  const h24SellRatio = 1 - h24BuyRatio;
  const unique24 =
    safeNum(txH24.uniqueTraders, 0) ||
    Math.max(safeNum(txH24.buyers, 0), safeNum(txH24.sellers, 0));
  const uniqueRatio = h24Total > 0 ? unique24 / h24Total : 0;

  let p3Score = 22;
  const p3Flags = [];

  if (h24Total < 10) {
    p3Score += 42;
    p3Flags.push('ultra-thin tx count');
  }
  // Honeypot / freeze-trap signature: heavy buys with almost zero sells
  if (h24Total >= 25 && h24BuyRatio > 0.92 && safeNum(txH24.sellers, 0) <= 3) {
    p3Score += 62;
    p3Flags.push('honeypot/sell-block skew');
  }
  // Acute 1h dump wave
  if (h1Total >= 10 && h1BuyRatio < 0.28) {
    p3Score += 38;
    p3Flags.push('1h sell cascade');
  } else if (h1Total >= 10 && h1BuyRatio < 0.38) {
    p3Score += 18;
    p3Flags.push('1h sell pressure');
  }
  // Sustained 24h distribution
  if (h24Total >= 20 && h24SellRatio > 0.65) {
    p3Score += 24;
    p3Flags.push('24h distribution');
  }
  // Bot-loop wash signature (many txs from tiny unique trader cohort)
  if (h24Total >= 100 && unique24 > 0 && uniqueRatio < 0.12) {
    p3Score += 30;
    p3Flags.push(`low unique cohort (${(uniqueRatio * 100).toFixed(0)}%)`);
  }

  p3Score = Math.round(clamp(p3Score, 6, 100));
  const p3Evidence = `24h ${txH24.buys}B/${txH24.sells}S (${(h24BuyRatio * 100).toFixed(0)}% buy, ${unique24} traders); 1h ${txH1.buys}B/${txH1.sells}S${p3Flags.length ? ` [${p3Flags.join(', ')}]` : ''}`;

  // --- PILLAR 4: Pool Age, Venue & CoinGecko Catalog Maturity (14%) ---
  let ageHours = safeNum(pool?.ageHours, -1);
  if (ageHours < 0 && pool?.createdAt) {
    const parsed = Date.parse(pool.createdAt);
    if (Number.isFinite(parsed)) {
      ageHours = Math.max(0, (nowMs - parsed) / 3_600_000);
    }
  }
  let p4Score;
  if (ageHours < 0) {
    p4Score = 55;
  } else if (ageHours < 1) {
    p4Score = 96;
  } else if (ageHours < 6) {
    p4Score = 84;
  } else if (ageHours < 24) {
    p4Score = 68;
  } else if (ageHours < 168) {
    p4Score = 46;
  } else if (ageHours < 720) {
    p4Score = 26;
  } else {
    p4Score = 12;
  }
  // CoinGecko verified listing reduces unverified-rug likelihood
  if (pool?.coingeckoCoinId) {
    p4Score = Math.max(5, p4Score - 12);
  }
  const p4Evidence = `Age ${ageHours >= 0 ? formatAgeHours(ageHours) : 'unknown'} on ${pool?.dexName || pool?.dexId || 'Solana DEX'}${pool?.coingeckoCoinId ? ` · CoinGecko ID: ${pool.coingeckoCoinId}` : ' · Unindexed long-tail mint'}`;

  // --- PILLAR 5: $10k Benchmark AMM Execution Slippage Fragility (18%) ---
  const impact10k = computeSingleHopImpact(10_000, reserveUsd, feeRate);
  const imp10 = impact10k.priceImpactPct;
  let p5Score;
  if (imp10 < 0.4) p5Score = 8;
  else if (imp10 < 1.0) p5Score = 22;
  else if (imp10 < 2.5) p5Score = 44;
  else if (imp10 < 6.0) p5Score = 66;
  else if (imp10 < 15.0) p5Score = 84;
  else p5Score = 97;

  const maxSafe1Pct = computeMaxSafeOrder(reserveUsd, 1.0, feeRate);
  const p5Evidence = `$10k impact ${imp10.toFixed(2)}% (fee ${(feeRate * 100).toFixed(2)}%); max <=1% clip ${formatUsd(maxSafe1Pct)}`;

  // --- PILLAR 6: Momentum-vs-Liquidity Divergence & Volatility (14%) ---
  const ohlcvMetrics = options.ohlcv ? computeOhlcvMetrics(options.ohlcv) : null;
  let p6Score = 18;
  const p6Notes = [];

  if (priceChangeH24 <= -45 || priceChangeH1 <= -20) {
    p6Score += 62;
    p6Notes.push('active drawdown cascade');
  } else if (priceChangeH24 <= -20) {
    p6Score += 32;
    p6Notes.push('heavy 24h drawdown');
  } else if (priceChangeH24 >= 120 && reserveUsd < 150_000) {
    p6Score += 58;
    p6Notes.push('parabolic pump on thin liquidity');
  } else if (priceChangeH24 >= 60 && reserveUsd < 75_000) {
    p6Score += 42;
    p6Notes.push('thin-book momentum spike');
  } else if (Math.abs(priceChangeH1) >= 18) {
    p6Score += 28;
    p6Notes.push('sharp 1h dislocation');
  } else if (Math.abs(priceChangeH24) >= 45) {
    p6Score += 20;
    p6Notes.push('elevated 24h swing');
  }

  if (ohlcvMetrics && ohlcvMetrics.candles >= 6 && ohlcvMetrics.hourlyVolPct > 12) {
    p6Score += 18;
    p6Notes.push(`high OHLCV σ=${ohlcvMetrics.hourlyVolPct}%/h`);
  }

  p6Score = Math.round(clamp(p6Score, 6, 100));
  const p6Evidence = `1h ${formatPct(priceChangeH1)} · 24h ${formatPct(priceChangeH24)}${ohlcvMetrics && ohlcvMetrics.candles >= 2 ? ` · 24h range ${ohlcvMetrics.rangePct}%` : ''}${p6Notes.length ? ` (${p6Notes.join(', ')})` : ' (contained variance)'}`;

  const pillars = [
    {
      key: 'liquidityToFdv',
      label: 'Liq / FDV Depth',
      shortLabel: 'Liq/FDV',
      score: p1Score,
      weight: PILLAR_WEIGHTS.liquidityToFdv,
      rawValue: Number(liqToFdvPct.toFixed(2)),
      evidence: p1Evidence,
    },
    {
      key: 'turnoverHealth',
      label: 'Volume Turnover',
      shortLabel: 'Turnover',
      score: p2Score,
      weight: PILLAR_WEIGHTS.turnoverHealth,
      rawValue: Number(turnover24h.toFixed(2)),
      evidence: p2Evidence,
    },
    {
      key: 'orderflowBalance',
      label: 'Orderflow Skew',
      shortLabel: 'Orderflow',
      score: p3Score,
      weight: PILLAR_WEIGHTS.orderflowBalance,
      rawValue: Number((h24BuyRatio * 100).toFixed(1)),
      evidence: p3Evidence,
    },
    {
      key: 'poolMaturity',
      label: 'Pool Maturity',
      shortLabel: 'Maturity',
      score: p4Score,
      weight: PILLAR_WEIGHTS.poolMaturity,
      rawValue: ageHours >= 0 ? Number(ageHours.toFixed(1)) : -1,
      evidence: p4Evidence,
    },
    {
      key: 'slippageDepth',
      label: 'Slippage Depth',
      shortLabel: 'Slippage',
      score: p5Score,
      weight: PILLAR_WEIGHTS.slippageDepth,
      rawValue: imp10,
      evidence: p5Evidence,
    },
    {
      key: 'momentumDivergence',
      label: 'Momentum / Liq',
      shortLabel: 'Momentum',
      score: p6Score,
      weight: PILLAR_WEIGHTS.momentumDivergence,
      rawValue: priceChangeH24,
      evidence: p6Evidence,
    },
  ];

  const fragilityScore = Math.round(
    clamp(
      pillars.reduce((sum, p) => sum + p.score * p.weight, 0),
      0,
      100
    )
  );

  const riskTier =
    fragilityScore <= 30
      ? 'LOW'
      : fragilityScore <= 52
        ? 'MODERATE'
        : fragilityScore <= 72
          ? 'ELEVATED'
          : 'CRITICAL';

  return {
    fragilityScore,
    riskTier,
    pillars,
    metrics: {
      reserveUsd,
      fdvUsd,
      liqToFdvPct: Number(liqToFdvPct.toFixed(2)),
      turnover24h: Number(turnover24h.toFixed(2)),
      h1BuyRatioPct: Number((h1BuyRatio * 100).toFixed(1)),
      h24BuyRatioPct: Number((h24BuyRatio * 100).toFixed(1)),
      uniqueTraders24h: unique24,
      uniqueRatioPct: Number((uniqueRatio * 100).toFixed(1)),
      ageHours: ageHours >= 0 ? Number(ageHours.toFixed(2)) : null,
      impact10kPct: imp10,
      maxSafe1PctUsd: maxSafe1Pct,
      feeRatePct: Number((feeRate * 100).toFixed(3)),
      ohlcv: ohlcvMetrics,
    },
  };
}

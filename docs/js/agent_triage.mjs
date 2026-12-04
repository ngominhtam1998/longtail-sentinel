/**
 * LongTail Sentinel — Autonomous Pre-Trade Triage & Execution Guardrail Agent.
 * Produces deterministic, provenance-grounded TRADE / SPLIT-ROUTE / AVOID decisions
 * with exact max safe order sizing, TWAP execution plan, and exportable Risk Dossiers.
 */

import { formatUsd, formatPct, formatAgeHours, formatPrice } from './formatters.mjs';
import {
  evaluatePoolFragility,
  computeSlippageCurve,
  computeTwapPlan,
} from './risk_engine.mjs';

export const RISK_POLICIES = Object.freeze({
  conservative: {
    id: 'conservative',
    label: 'Conservative (Institutional)',
    maxFragilityTrade: 35,
    maxFragilityAvoid: 58,
    minReserveUsd: 100_000,
    minAgeHours: 24,
    maxVolumeSharePct: 5,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced (Desk Quant)',
    maxFragilityTrade: 48,
    maxFragilityAvoid: 68,
    minReserveUsd: 30_000,
    minAgeHours: 2,
    maxVolumeSharePct: 12,
  },
  aggressive: {
    id: 'aggressive',
    label: 'Aggressive (Long-Tail Scout)',
    maxFragilityTrade: 60,
    maxFragilityAvoid: 78,
    minReserveUsd: 10_000,
    minAgeHours: 0.25,
    maxVolumeSharePct: 25,
  },
});

/**
 * Runs complete autonomous triage & execution guardrail evaluation on a normalized Solana pool.
 */
export function runAutonomousTriage(pool, options = {}) {
  const orderUsd = Math.max(10, Number(options.orderUsd ?? 5000));
  const maxSlippagePct = Math.max(0.1, Number(options.maxSlippagePct ?? 1.0));
  const policyKey = String(options.policy || 'balanced').toLowerCase();
  const policy = RISK_POLICIES[policyKey] || RISK_POLICIES.balanced;
  const nowMs = options.nowMs ?? Date.now();
  const evaluatedAt = new Date(nowMs).toISOString();

  const fragility = evaluatePoolFragility(pool, { nowMs, ohlcv: options.ohlcv });
  const slippageCurve = computeSlippageCurve(pool, orderUsd);
  const twap = computeTwapPlan(pool, orderUsd, maxSlippagePct);
  const m = fragility.metrics;

  const checks = [];
  let hardBlocks = 0;
  let splitTriggers = 0;

  const addCheck = (code, status, title, detail) => {
    checks.push({ code, status, title, detail });
    if (status === 'BLOCK') hardBlocks++;
    if (status === 'WARN') splitTriggers++;
  };

  // 1. Reserve Depth Floor Check
  if (m.reserveUsd < policy.minReserveUsd * 0.4) {
    addCheck(
      'THIN_RESERVE_CRITICAL',
      'BLOCK',
      'Critical Liquidity Depth Floor',
      `Pool reserve ${formatUsd(m.reserveUsd)} is far below ${policy.id} floor (${formatUsd(policy.minReserveUsd)}). High rug/exit-trap risk.`
    );
  } else if (m.reserveUsd < policy.minReserveUsd) {
    addCheck(
      'THIN_RESERVE_WARN',
      'WARN',
      'Below Policy Reserve Floor',
      `Reserve ${formatUsd(m.reserveUsd)} sits under preferred ${formatUsd(policy.minReserveUsd)} threshold; enforce capped clips.`
    );
  } else {
    addCheck(
      'RESERVE_DEPTH_OK',
      'PASS',
      'Reserve Depth Verified',
      `Pool reserve ${formatUsd(m.reserveUsd)} clears ${policy.id} floor (${formatUsd(policy.minReserveUsd)}).`
    );
  }

  // 2. Composite Fragility Ceiling Check
  if (fragility.fragilityScore >= policy.maxFragilityAvoid) {
    addCheck(
      'FRAGILITY_CEILING_BREACH',
      'BLOCK',
      '6-Factor Fragility Ceiling Breached',
      `Composite fragility ${fragility.fragilityScore}/100 (${fragility.riskTier}) exceeds ${policy.id} hard block (${policy.maxFragilityAvoid}).`
    );
  } else if (fragility.fragilityScore > policy.maxFragilityTrade) {
    addCheck(
      'FRAGILITY_ELEVATED',
      'WARN',
      'Elevated Long-Tail Fragility',
      `Composite fragility ${fragility.fragilityScore}/100 (${fragility.riskTier}) exceeds direct-trade cap (${policy.maxFragilityTrade}); require TWAP or reduced sizing.`
    );
  } else {
    addCheck(
      'FRAGILITY_OK',
      'PASS',
      'Fragility Within Policy Band',
      `Composite fragility ${fragility.fragilityScore}/100 (${fragility.riskTier}) passes ${policy.id} threshold.`
    );
  }

  // 3. AMM Slippage Impact Guardrail Check
  if (twap.singleShotImpactPct > maxSlippagePct * 5) {
    addCheck(
      'SLIPPAGE_SEVERE',
      'BLOCK',
      'Severe AMM Price Impact',
      `${formatUsd(orderUsd)} single-shot incurs ${twap.singleShotImpactPct.toFixed(2)}% impact (>5x your ${maxSlippagePct.toFixed(2)}% cap). Max safe single clip: ${formatUsd(twap.maxSafeSingleOrderUsd)}.`
    );
  } else if (twap.singleShotImpactPct > maxSlippagePct) {
    addCheck(
      'SLIPPAGE_SPLIT_REQUIRED',
      'WARN',
      'Single-Shot Slippage Breach — TWAP Required',
      `${formatUsd(orderUsd)} incurs ${twap.singleShotImpactPct.toFixed(2)}% impact vs ${maxSlippagePct.toFixed(2)}% cap. Split into ${twap.slices} slices of ${formatUsd(twap.sliceSizeUsd)} every ${twap.intervalMinutes}m.`
    );
  } else {
    addCheck(
      'SLIPPAGE_OK',
      'PASS',
      'Slippage Within Guardrail Cap',
      `${formatUsd(orderUsd)} single-shot impact is ${twap.singleShotImpactPct.toFixed(2)}% (<= ${maxSlippagePct.toFixed(2)}% cap).`
    );
  }

  // 4. Honeypot / Severe Orderflow Anomaly Check
  const pOrderflow = fragility.pillars.find((p) => p.key === 'orderflowBalance');
  const pMomentum = fragility.pillars.find((p) => p.key === 'momentumDivergence');
  if (pOrderflow && pOrderflow.score >= 80) {
    addCheck(
      'ORDERFLOW_TOXIC',
      'BLOCK',
      'Toxic Orderflow / Honeypot Signature',
      pOrderflow.evidence
    );
  } else if (pOrderflow && pOrderflow.score >= 55) {
    addCheck('ORDERFLOW_SKEW', 'WARN', 'Orderflow Imbalance Warning', pOrderflow.evidence);
  } else {
    addCheck('ORDERFLOW_OK', 'PASS', 'Two-Sided Orderflow Active', pOrderflow?.evidence || 'Balanced buy/sell activity.');
  }

  // 5. Pool Age / Launch Sniper-Zone Check
  if (m.ageHours !== null && m.ageHours < policy.minAgeHours) {
    addCheck(
      'NEW_POOL_SNIPER_ZONE',
      m.ageHours < 0.5 ? 'BLOCK' : 'WARN',
      'Ultra-Fresh Pool Maturity Risk',
      `Pool age is ${formatAgeHours(m.ageHours)} (policy minimum: ${formatAgeHours(policy.minAgeHours)}). High sniper/LP-pull hazard.`
    );
  } else {
    addCheck(
      'POOL_AGE_OK',
      'PASS',
      'Pool Age Verified',
      `Pool age ${m.ageHours !== null ? formatAgeHours(m.ageHours) : 'n/a'} satisfies ${policy.id} maturity check.`
    );
  }

  // 6. Order Size vs 24h Pool Volume Participation Check
  if (twap.volumeSharePct > policy.maxVolumeSharePct * 2.5) {
    addCheck(
      'VOLUME_IMPACT_CRITICAL',
      'BLOCK',
      'Order Dominates 24h DEX Volume',
      `Order ${formatUsd(orderUsd)} equals ${twap.volumeSharePct.toFixed(1)}% of entire 24h pool volume (${formatUsd(pool.volume24hUsd)}). Exit liquidity severely constrained.`
    );
  } else if (twap.volumeSharePct > policy.maxVolumeSharePct) {
    addCheck(
      'VOLUME_SHARE_ELEVATED',
      'WARN',
      'High Participation of 24h Volume',
      `Order equals ${twap.volumeSharePct.toFixed(1)}% of 24h pool volume (${formatUsd(pool.volume24hUsd)}); stagger via TWAP.`
    );
  } else {
    addCheck(
      'VOLUME_SHARE_OK',
      'PASS',
      'Healthy Volume Participation',
      `Order represents ${twap.volumeSharePct.toFixed(2)}% of 24h volume (${formatUsd(pool.volume24hUsd)}).`
    );
  }

  // 7. Drawdown / Parabolic Thin-Book Momentum Check
  if (pMomentum && pMomentum.score >= 76) {
    addCheck('MOMENTUM_EXTREME', 'WARN', 'Extreme Momentum-Liquidity Divergence', pMomentum.evidence);
  }

  // Deterministic Final Verdict
  let verdict = 'TRADE';
  let verdictHeadline = `Cleared for direct execution up to ${formatUsd(twap.maxSafeSingleOrderUsd)} (<= ${maxSlippagePct.toFixed(2)}% impact).`;
  if (hardBlocks > 0) {
    verdict = 'AVOID';
    const topBlock = checks.find((c) => c.status === 'BLOCK');
    verdictHeadline = `Guardrail BLOCKED (${hardBlocks} hard trigger${hardBlocks > 1 ? 's' : ''}): ${topBlock.title}.`;
  } else if (splitTriggers > 0) {
    verdict = 'SPLIT-ROUTE';
    verdictHeadline = twap.needsSplit
      ? `Execute via ${twap.slices}-slice TWAP (${formatUsd(twap.sliceSizeUsd)} every ${twap.intervalMinutes}m) to cap impact <= ${maxSlippagePct.toFixed(2)}%.`
      : `Proceed with caution: ${splitTriggers} guardrail warning${splitTriggers > 1 ? 's' : ''} active; cap clip <= ${formatUsd(twap.maxSafeSingleOrderUsd)}.`;
  }

  // Data completeness confidence (0-100%)
  let confidence = 62;
  if (m.reserveUsd > 0) confidence += 10;
  if (m.fdvUsd > 0) confidence += 6;
  if (pool.txH24?.buys + pool.txH24?.sells > 0) confidence += 8;
  if (pool.createdAt) confidence += 5;
  if (m.ohlcv && m.ohlcv.candles >= 6) confidence += 6;
  if (pool.coingeckoCoinId) confidence += 3;
  confidence = Math.min(100, confidence);

  const solanaLinks = {
    geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`,
    solscanPoolUrl: `https://solscan.io/account/${pool.poolAddress}`,
    solscanTokenUrl: pool.baseMint ? `https://solscan.io/token/${pool.baseMint}` : `https://solscan.io/account/${pool.poolAddress}`,
    jupiterSwapUrl: pool.baseMint
      ? `https://jup.ag/swap/USDC-${pool.baseMint}`
      : 'https://jup.ag/',
  };

  const groundedSummary = [
    `[${verdict}] ${pool.name} on ${pool.dexName} (Solana) scored ${fragility.fragilityScore}/100 fragility (${fragility.riskTier}) under ${policy.label} policy.`,
    `Live GeckoTerminal reserve is ${formatUsd(m.reserveUsd)} against ${m.fdvUsd > 0 ? `${formatUsd(m.fdvUsd)} FDV (${m.liqToFdvPct}% backing)` : 'unreported FDV'}, with ${formatUsd(pool.volume24hUsd)} 24h volume (${m.turnover24h}x turnover).`,
    `Exact constant-product AMM model (fee ${m.feeRatePct}%): a ${formatUsd(orderUsd)} single-shot order incurs ${twap.singleShotImpactPct.toFixed(2)}% price impact (${formatUsd(twap.singleShotCostUsd)} total cost). Max safe single order at <=${maxSlippagePct.toFixed(2)}% impact is ${formatUsd(twap.maxSafeSingleOrderUsd)}.`,
    twap.needsSplit
      ? `Recommended TWAP execution: ${twap.slices} slices x ${formatUsd(twap.sliceSizeUsd)} spaced ${twap.intervalMinutes}m apart (~${twap.perSliceImpactPct.toFixed(2)}% per-slice impact, est. savings ${formatUsd(twap.estimatedSavingsUsd)} / ${twap.estimatedSavingsBps} bps).`
      : `Order fits inside single-clip guardrail (${twap.singleShotImpactPct.toFixed(2)}% <= ${maxSlippagePct.toFixed(2)}%).`,
  ];

  return {
    evaluatedAt,
    verdict,
    verdictHeadline,
    confidence,
    policy,
    pool,
    fragility,
    slippageCurve,
    twap,
    checks,
    counts: {
      pass: checks.filter((c) => c.status === 'PASS').length,
      warn: checks.filter((c) => c.status === 'WARN').length,
      block: checks.filter((c) => c.status === 'BLOCK').length,
    },
    groundedSummary,
    solanaLinks,
    provenance: {
      provider: 'CoinGecko API v3 & GeckoTerminal On-Chain API v2',
      attribution: 'Data provided by CoinGecko (https://www.coingecko.com/en/api)',
      endpoint: pool.sourceEndpoint || `/networks/solana/pools/${pool.poolAddress}`,
      poolAddress: pool.poolAddress,
      baseMint: pool.baseMint,
      coingeckoCoinId: pool.coingeckoCoinId,
    },
  };
}

/**
 * Generates an exportable institutional Markdown Risk Dossier with full provenance & CoinGecko attribution.
 */
export function buildMarkdownDossier(report) {
  const { pool, fragility, twap, checks, slippageCurve, solanaLinks } = report;
  const lines = [
    `# LongTail Sentinel — Solana Liquidity Risk & Execution Dossier`,
    ``,
    `- **Pair:** ${pool.name} (\`${pool.dexName}\`, Solana Mainnet)`,
    `- **Autonomous Verdict:** **${report.verdict}** (Confidence: ${report.confidence}% · Policy: ${report.policy.label})`,
    `- **6-Factor Fragility Score:** **${fragility.fragilityScore} / 100** (${fragility.riskTier})`,
    `- **Evaluated At (UTC):** ${report.evaluatedAt}`,
    `- **Pool Address:** \`${pool.poolAddress}\``,
    `- **Base SPL Mint:** \`${pool.baseMint || 'n/a'}\``,
    `- **Spot Price:** ${formatPrice(pool.priceUsd)} (1h: ${formatPct(pool.priceChangeH1)} | 24h: ${formatPct(pool.priceChangeH24)})`,
    `- **Links:** [GeckoTerminal](${solanaLinks.geckoTerminalUrl}) · [Solscan Token](${solanaLinks.solscanTokenUrl}) · [Jupiter Swap](${solanaLinks.jupiterSwapUrl})`,
    ``,
    `## Executive Guardrail Summary`,
    ...report.groundedSummary.map((s) => `- ${s}`),
    ``,
    `## 6-Pillar Liquidity Fragility Breakdown`,
    `| Pillar | Weight | Fragility (0-100) | Grounded Telemetry Evidence |`,
    `|---|---:|---:|---|`,
    ...fragility.pillars.map(
      (p) => `| ${p.label} | ${Math.round(p.weight * 100)}% | ${p.score} | ${p.evidence} |`
    ),
    ``,
    `## Constant-Product AMM Slippage Impact Curve`,
    `| Order Size (USD) | Pure Impact % | Total 1-Hop Cost % | Route | Total Route Cost (USD) |`,
    `|---:|---:|---:|---|---:|`,
    ...slippageCurve.map(
      (row) =>
        `| ${formatUsd(row.orderUsd)} | ${row.priceImpactPct.toFixed(2)}% | ${row.totalCostPct.toFixed(2)}% | ${row.routeLabel} | ${formatUsd(row.twoHopExecutionCostUsd)} |`
    ),
    ``,
    `## TWAP Execution Plan (Target: ${formatUsd(twap.orderUsd)}, Cap <= ${twap.maxSlippagePct}%)`,
    `- **Max Safe Single Order (<= ${twap.maxSlippagePct}% impact):** ${formatUsd(twap.maxSafeSingleOrderUsd)}`,
    `- **Recommended Slices:** ${twap.slices} x ${formatUsd(twap.sliceSizeUsd)} (Interval: ${twap.intervalMinutes}m, Total Duration: ${twap.totalDurationMinutes}m)`,
    `- **Single-Shot vs Per-Slice Impact:** ${twap.singleShotImpactPct.toFixed(2)}% -> ${twap.perSliceImpactPct.toFixed(2)}%`,
    `- **Estimated TWAP Savings:** ${formatUsd(twap.estimatedSavingsUsd)} (${twap.estimatedSavingsBps} bps, replenishment factor ${twap.replenishmentFactor})`,
    ``,
    `## Guardrail Policy Checks`,
    ...checks.map((c) => `- **[${c.status}] ${c.title}** (\`${c.code}\`): ${c.detail}`),
    ``,
    `---`,
    `*Data provided by [CoinGecko API](https://www.coingecko.com/en/api) & [GeckoTerminal](https://www.geckoterminal.com/). Generated deterministically by LongTail Sentinel — analytical risk tooling, not financial advice.*`,
  ];
  return lines.join('\n');
}

export function buildJsonDossier(report) {
  return JSON.stringify(report, null, 2);
}

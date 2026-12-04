/**
 * LongTail Sentinel — Zero-Dependency Institutional SVG Chart Renderers.
 * Renders crisp 6-Pillar Fragility Radar, Constant-Product AMM Slippage Curve, and 24h OHLCV Candlesticks.
 */

import { formatUsd, formatPrice, clamp } from './formatters.mjs';

function riskStrokeColor(score) {
  if (score <= 30) return '#22c55e';
  if (score <= 52) return '#38bdf8';
  if (score <= 72) return '#f59e0b';
  return '#ef4444';
}

/**
 * Hexagonal 6-Pillar Liquidity Fragility Radar Chart (SVG).
 */
export function renderFragilityRadarSvg(pillars = [], fragilityScore = 0) {
  const w = 340;
  const h = 260;
  const cx = w / 2;
  const cy = h / 2 + 4;
  const maxR = 84;
  const count = Math.max(6, pillars.length);

  const angleFor = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / count;
  const pt = (i, frac) => {
    const a = angleFor(i);
    return [cx + Math.cos(a) * maxR * frac, cy + Math.sin(a) * maxR * frac];
  };

  const rings = [0.25, 0.5, 0.75, 1.0]
    .map((frac) => {
      const pts = Array.from({ length: count }, (_, i) => pt(i, frac).map((n) => n.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${pts}" fill="none" stroke="#1e2a38" stroke-width="1" />`;
    })
    .join('');

  const axes = Array.from({ length: count }, (_, i) => {
    const [x, y] = pt(i, 1);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#233142" stroke-width="1" />`;
  }).join('');

  const color = riskStrokeColor(fragilityScore);
  const dataPoints = pillars.map((p, i) => pt(i, clamp(p.score / 100, 0.08, 1)));
  const polyStr = dataPoints.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  const dots = dataPoints
    .map(([x, y], i) => {
      const pColor = riskStrokeColor(pillars[i].score);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${pColor}" stroke="#0a0e14" stroke-width="1.5" />`;
    })
    .join('');

  const labels = pillars
    .map((p, i) => {
      const [lx, ly] = pt(i, 1.27);
      const anchor = Math.abs(lx - cx) < 12 ? 'middle' : lx > cx ? 'start' : 'end';
      const dy = ly < cy - 50 ? -2 : ly > cy + 50 ? 11 : 4;
      const scoreCol = riskStrokeColor(p.score);
      return `<text x="${lx.toFixed(1)}" y="${(ly + dy).toFixed(1)}" text-anchor="${anchor}" fill="#9fb0c5" font-size="10.5" font-family="Inter, system-ui, sans-serif" font-weight="600">${p.shortLabel} <tspan fill="${scoreCol}" font-family="JetBrains Mono, monospace">${p.score}</tspan></text>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="6-Pillar Liquidity Fragility Radar">
    ${rings}
    ${axes}
    <polygon points="${polyStr}" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="2" />
    ${dots}
    <circle cx="${cx}" cy="${cy}" r="18" fill="#0a0e14" stroke="#233142" stroke-width="1" />
    <text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="${color}" font-size="13" font-weight="800" font-family="JetBrains Mono, monospace">${fragilityScore}</text>
    ${labels}
  </svg>`;
}

/**
 * Constant-Product AMM Slippage Impact Curve (SVG).
 * X-axis: Log-scaled Order Size ($1k -> $100k).
 * Y-axis: AMM Price Impact (%).
 */
export function renderSlippageCurveSvg(curve = [], currentOrderUsd = 5000, maxSlippagePct = 1.0, twapPlan = null) {
  const w = 420;
  const h = 260;
  const padL = 46;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const valid = curve.filter((pt) => pt.orderUsd > 0);
  if (!valid.length) {
    return `<svg viewBox="0 0 ${w} ${h}"><text x="50%" y="50%" text-anchor="middle" fill="#64748b" font-size="12">No AMM curve data</text></svg>`;
  }

  const minLog = Math.log10(Math.min(1000, valid[0].orderUsd));
  const maxLog = Math.log10(Math.max(100_000, valid[valid.length - 1].orderUsd));
  const maxImpactRaw = Math.max(
    maxSlippagePct * 2.5,
    ...valid.map((v) => v.priceImpactPct),
    5
  );
  const yMax = Math.min(100, Math.ceil(maxImpactRaw / 5) * 5);

  const mapX = (usd) => {
    const lx = Math.log10(Math.max(100, usd));
    const t = clamp((lx - minLog) / Math.max(0.1, maxLog - minLog), 0, 1);
    return padL + t * plotW;
  };
  const mapY = (pct) => {
    const t = clamp(pct / Math.max(1, yMax), 0, 1);
    return padT + plotH - t * plotH;
  };

  // Horizontal grid lines
  const yTicks = [0, 0.25, 0.5, 0.75, 1.0].map((f) => yMax * f);
  const hGrid = yTicks
    .map((val) => {
      const y = mapY(val);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="#1b2633" stroke-width="1" />
      <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${val.toFixed(val < 5 ? 1 : 0)}%</text>`;
    })
    .join('');

  // X ticks ($1k, $5k, $10k, $50k, $100k)
  const xTickVals = [1000, 5000, 10000, 50000, 100000];
  const xGrid = xTickVals
    .map((val) => {
      const x = mapX(val);
      return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#141e29" stroke-width="1" />
      <text x="${x.toFixed(1)}" y="${h - 10}" text-anchor="middle" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${formatUsd(val)}</text>`;
    })
    .join('');

  // Polyline & Area fill
  const linePts = valid.map((pt) => `${mapX(pt.orderUsd).toFixed(1)},${mapY(pt.priceImpactPct).toFixed(1)}`);
  const areaPts = [
    `${mapX(valid[0].orderUsd).toFixed(1)},${(padT + plotH).toFixed(1)}`,
    ...linePts,
    `${mapX(valid[valid.length - 1].orderUsd).toFixed(1)},${(padT + plotH).toFixed(1)}`,
  ].join(' ');

  // Guardrail threshold horizontal dashed line
  const capY = mapY(maxSlippagePct);
  const capLine = `<line x1="${padL}" y1="${capY.toFixed(1)}" x2="${w - padR}" y2="${capY.toFixed(1)}" stroke="#f59e0b" stroke-width="1.25" stroke-dasharray="4 3" />
    <text x="${w - padR - 4}" y="${Math.max(padT + 10, capY - 5).toFixed(1)}" text-anchor="end" fill="#f59e0b" font-size="9.5" font-family="JetBrains Mono, monospace">CAP ${maxSlippagePct.toFixed(1)}%</text>`;

  // Current order marker + TWAP slice marker
  const currPt =
    valid.find((v) => Math.abs(v.orderUsd - currentOrderUsd) < 1) ||
    valid[Math.floor(valid.length / 2)];
  const cx = mapX(currPt.orderUsd);
  const cy = mapY(currPt.priceImpactPct);
  const currCol = currPt.priceImpactPct <= maxSlippagePct ? '#22c55e' : '#ef4444';

  let twapMarker = '';
  if (twapPlan && twapPlan.needsSplit && twapPlan.sliceSizeUsd > 0) {
    const tx = mapX(twapPlan.sliceSizeUsd);
    const ty = mapY(twapPlan.perSliceImpactPct);
    const tLabelX = Math.min(w - padR - 48, Math.max(padL + 58, tx + 18));
    const tLabelY = Math.max(padT + 14, ty - 12);
    twapMarker = `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#22c55e" stroke-width="1.2" stroke-dasharray="3 2" />
      <circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="4.5" fill="#22c55e" stroke="#070a0e" stroke-width="1.5" />
      <text x="${tLabelX.toFixed(1)}" y="${tLabelY.toFixed(1)}" text-anchor="middle" fill="#22c55e" stroke="#070a0e" stroke-width="3" paint-order="stroke" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">TWAP Slice ${twapPlan.perSliceImpactPct.toFixed(2)}%</text>`;
  }

  const cLabelX = Math.min(w - padR - 44, Math.max(padL + 56, cx));
  const cLabelY = Math.max(padT + 13, cy - 11);

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Constant-Product AMM Slippage Impact Curve">
    <defs>
      <linearGradient id="slipAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    ${hGrid}
    ${xGrid}
    <polygon points="${areaPts}" fill="url(#slipAreaGrad)" />
    <polyline points="${linePts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2.2" />
    ${capLine}
    ${twapMarker}
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="${currCol}" stroke="#070a0e" stroke-width="1.8" />
    <text x="${cLabelX.toFixed(1)}" y="${cLabelY.toFixed(1)}" text-anchor="middle" fill="${currCol}" stroke="#070a0e" stroke-width="3.2" paint-order="stroke" font-size="10" font-weight="700" font-family="JetBrains Mono, monospace">${formatUsd(currPt.orderUsd)}: ${currPt.priceImpactPct.toFixed(2)}%</text>
  </svg>`;
}

/**
 * 24h Hourly OHLCV Candlesticks + Volume Strip (SVG).
 */
export function renderOhlcvCandlesSvg(ohlcvList = [], metrics = null) {
  const w = 740;
  const h = 128;
  const padL = 68;
  const padR = 14;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const sorted = Array.isArray(ohlcvList)
    ? [...ohlcvList]
        .filter((c) => Array.isArray(c) && c.length >= 5 && Number(c[4]) > 0)
        .sort((a, b) => Number(a[0]) - Number(b[0]))
    : [];

  if (sorted.length < 2) {
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="24h Hourly OHLCV">
      <rect x="0" y="0" width="${w}" height="${h}" fill="#0a0e14" rx="6" />
      <text x="50%" y="54%" text-anchor="middle" fill="#64748b" font-size="12" font-family="JetBrains Mono, monospace">Hourly OHLCV candles unavailable for this ultra-new pool (live trades updating)</text>
    </svg>`;
  }

  let hi = -Infinity;
  let lo = Infinity;
  let maxVol = 0;
  for (const c of sorted) {
    hi = Math.max(hi, Number(c[2]));
    lo = Math.min(lo, Number(c[3]));
    maxVol = Math.max(maxVol, Number(c[5] || 0));
  }
  const span = Math.max(hi - lo, hi * 0.002, 1e-12);
  const priceH = plotH * 0.74;
  const volBaseY = padT + plotH;
  const volMaxH = plotH * 0.22;

  const mapY = (p) => padT + priceH - ((p - lo) / span) * priceH;
  const step = plotW / sorted.length;
  const bodyW = Math.max(4, Math.min(16, step * 0.56));

  const bars = sorted
    .map((c, idx) => {
      const open = Number(c[1]);
      const high = Number(c[2]);
      const low = Number(c[3]);
      const close = Number(c[4]);
      const vol = Number(c[5] || 0);
      const up = close >= open;
      const col = up ? '#22c55e' : '#ef4444';
      const xCenter = padL + idx * step + step / 2;
      const yHi = mapY(high);
      const yLo = mapY(low);
      const yTop = mapY(Math.max(open, close));
      const yBot = mapY(Math.min(open, close));
      const rectH = Math.max(1.5, yBot - yTop);
      const vH = maxVol > 0 ? (vol / maxVol) * volMaxH : 0;

      return `<rect x="${(xCenter - bodyW / 2).toFixed(1)}" y="${(volBaseY - vH).toFixed(1)}" width="${bodyW.toFixed(1)}" height="${vH.toFixed(1)}" fill="${col}" fill-opacity="0.22" />
        <line x1="${xCenter.toFixed(1)}" y1="${yHi.toFixed(1)}" x2="${xCenter.toFixed(1)}" y2="${yLo.toFixed(1)}" stroke="${col}" stroke-width="1.2" />
        <rect x="${(xCenter - bodyW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${rectH.toFixed(1)}" fill="${col}" rx="1" />`;
    })
    .join('');

  const firstTs = new Date(Number(sorted[0][0]) * 1000).toISOString().slice(11, 16);
  const lastTs = new Date(Number(sorted[sorted.length - 1][0]) * 1000).toISOString().slice(11, 16);

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="24h Hourly OHLCV Candlesticks">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#18222f" stroke-width="1" />
    <line x1="${padL}" y1="${(padT + priceH).toFixed(1)}" x2="${w - padR}" y2="${(padT + priceH).toFixed(1)}" stroke="#18222f" stroke-width="1" />
    <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" fill="#95a4b8" font-size="9.5" font-family="JetBrains Mono, monospace">${formatPrice(hi)}</text>
    <text x="${padL - 6}" y="${(padT + priceH + 3).toFixed(1)}" text-anchor="end" fill="#95a4b8" font-size="9.5" font-family="JetBrains Mono, monospace">${formatPrice(lo)}</text>
    ${bars}
    <text x="${padL}" y="${h - 5}" fill="#64748b" font-size="9.5" font-family="JetBrains Mono, monospace">${firstTs} UTC</text>
    <text x="${w - padR}" y="${h - 5}" text-anchor="end" fill="#64748b" font-size="9.5" font-family="JetBrains Mono, monospace">${lastTs} UTC · ${sorted.length}h candles${metrics ? ` · σ=${metrics.hourlyVolPct}%/h` : ''}</text>
  </svg>`;
}

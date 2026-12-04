/**
 * Institutional number, currency, percentage, age, and Solana Base58 formatting utilities.
 * Zero external dependencies — isomorphic across Node 24 and modern browsers.
 */

const BASE58_SOLANA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(value) {
  return typeof value === 'string' && BASE58_SOLANA_RE.test(value.trim());
}

export function safeNum(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function formatUsd(value, compact = true) {
  const n = safeNum(value, 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (!compact) {
    return `${sign}$${abs.toLocaleString('en-US', {
      minimumFractionDigits: abs < 1 ? 4 : 2,
      maximumFractionDigits: abs < 1 ? 6 : 2,
    })}`;
  }
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs > 0) return `${sign}$${abs.toFixed(4)}`;
  return '$0.00';
}

export function formatPrice(value) {
  const n = safeNum(value, 0);
  if (n <= 0) return '$0.00';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  if (n >= 0.0001) return `$${n.toFixed(7)}`;
  return `$${n.toExponential(3)}`;
}

export function formatPct(value, showSign = true, digits = 2) {
  const n = safeNum(value, 0);
  const sign = showSign && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(digits)}%`;
}

export function formatAgeHours(hours) {
  const h = safeNum(hours, 0);
  if (h < 0.02) return '<1m';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${h.toFixed(1)}h`;
  const days = h / 24;
  if (days < 90) return `${Math.round(days)}d`;
  return `${(days / 30).toFixed(1)}mo`;
}

export function shortenAddress(addr, lead = 5, tail = 4) {
  if (!addr || typeof addr !== 'string') return '—';
  const clean = addr.trim();
  if (clean.length <= lead + tail + 2) return clean;
  return `${clean.slice(0, lead)}…${clean.slice(-tail)}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

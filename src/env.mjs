/**
 * Minimal zero-dep .env parser and local snapshot loader for Node 24 CLI / HTTP / MCP runtime.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DOCS_DIR = path.join(ROOT_DIR, 'docs');
export const SNAPSHOT_PATH = path.join(DOCS_DIR, 'data', 'snapshot.json');

export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore missing or unreadable .env
  }
}

export async function readLocalSnapshot() {
  if (!fs.existsSync(SNAPSHOT_PATH)) return null;
  const raw = await fs.promises.readFile(SNAPSHOT_PATH, 'utf8');
  return JSON.parse(raw);
}

export function getRuntimeConfig() {
  loadDotEnv();
  return {
    apiKey: process.env.COINGECKO_API_KEY || '',
    apiTier: process.env.COINGECKO_API_TIER || (process.env.COINGECKO_API_KEY ? 'demo' : 'public'),
    port: Number(process.env.PORT || 4740),
    cacheTtlMs: Number(process.env.CACHE_TTL_MS || 90_000),
  };
}

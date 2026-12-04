# LongTail Sentinel

**Real-time Long-Tail Solana Liquidity Risk, Constant-Product AMM Slippage Impact & Autonomous Pre-Trade Guardrail Terminal** — built from scratch in December 2026 for the **CoinGecko × Superteam Long Tail Hackathon** (*Trading & Financial Markets* track).

- **Live Web Terminal (GitHub Pages):** https://ngominhtam1998.github.io/longtail-sentinel/
- **Repository:** https://github.com/ngominhtam1998/longtail-sentinel
- **Runtime:** Zero external npm dependencies (`Node.js >= 20` / ES Modules) · Works out of the box with **zero API keys** (supports optional CoinGecko Demo & Pro/Analyst keys via `.env` or session drawer).

> *Data provided by [CoinGecko API](https://www.coingecko.com/en/api) & [GeckoTerminal](https://www.geckoterminal.com/). Analytical liquidity-risk & execution-sizing tooling — not financial advice.*

---

## Screenshots

### 1. Live Solana Long-Tail Pool Scanner & `AVOID` Guardrail Enforcement
![LongTail Sentinel Desktop Overview](docs/screenshots/01-desktop-overview.png)

### 2. Deep Pool Audit (`QTC / USDC` on Raydium CLMM) — `SPLIT-ROUTE` TWAP Slicer, Slippage Curve & Live 24h OHLCV
![LongTail Sentinel Deep Audit & TWAP Slicer](docs/screenshots/02-deep-audit-twap.png)

### 3. Ultra-Fresh Solana Launches Scanner (`New Launches` Feed — Sniper-Zone & Thin-Book Detection)
![LongTail Sentinel New Launches Scanner](docs/screenshots/03-new-launches-scanner.png)

---

## What It Solves

Long-tail Solana DEX pools look attractive on surface price charts, yet a single `$5,000–$10,000` market swap on a `$40k` Raydium or PumpSwap pool routinely loses **15%–40% to constant-product AMM slippage**, or walks directly into thin FDV overhangs, wash-traded volume churn, or one-sided orderflow traps.

**LongTail Sentinel** gives Solana traders, desk quants, LPs, and autonomous trading bots an instant, zero-hallucination **pre-trade liquidity guardrail**:

1. **6-Factor Long-Tail Rug & Liquidity Fragility Score (`0–100`):**
   | Pillar | Weight | Underlying Telemetry |
   |---|---:|---|
   | **Liq / FDV Depth** | 22% | Pool `reserve_in_usd / fdv_usd` backing ratio + absolute reserve floor |
   | **Volume Turnover** | 16% | `volume_24h / reserve_in_usd` detecting zombie pools (`<0.05x`) vs wash-churn (`>20x`) |
   | **Orderflow Skew** | 16% | `h1` & `h24` buys/sells + `unique_traders` ratio catching honeypot skew, sell cascades & bot loops |
   | **Pool Maturity** | 14% | Exact `pool_created_at` age + Solana DEX venue + CoinGecko index confirmation (`coingecko_coin_id`) |
   | **Slippage Depth** | 18% | Exact constant-product `$10,000` benchmark clip price impact |
   | **Momentum / Liquidity** | 14% | `h1`/`h24` price dislocation & 24h hourly OHLCV realized volatility (`σ`) vs reserve depth |
2. **Exact Constant-Product AMM Slippage & Multi-Hop Curve (`x · y = k`):**
   - Computes pure price impact, 1-hop total cost (impact + venue swap fee), and 2-hop (`Token -> SOL -> USDC`) route cost across `$1k / $5k / $10k / $25k / $50k / $100k` plus any custom order size.
   - Closed-form **Max Safe Single Order Size** keeping impact strictly `<= τ` (default `1.0%`):
     $$\Delta x_{\max}(\tau) = \frac{(R / 2) \cdot \tau}{(1 - \tau)(1 - f)}$$
3. **Interactive TWAP Execution Slicer:**
   - Splits oversized orders into disciplined child clips with replenishment-adjusted savings estimates (USD & bps) and trade-velocity-calibrated slice intervals.
4. **Autonomous Pre-Trade Guardrail (`TRADE` / `SPLIT-ROUTE` / `AVOID`):**
   - Available across **3 surfaces**: Interactive Web Terminal (`docs/index.html`), CI/Trading-Bot CLI (`cli.mjs` with exit codes `0=TRADE`, `2=SPLIT-ROUTE`, `3=AVOID`), and a zero-dep **Model Context Protocol (MCP) JSON-RPC 2.0 server** (`src/mcp_server.mjs`) for Claude/Cursor/Solana Agent Kit.
   - Exportable **Markdown** & **JSON** Risk Dossiers where every metric cites its exact CoinGecko/GeckoTerminal field provenance.

---

## How CoinGecko API is Used

LongTail Sentinel's quantitative engine is driven end-to-end by **CoinGecko API v3** and **GeckoTerminal On-Chain API v2** (with automatic upgrade to CoinGecko Analyst/Pro `https://pro-api.coingecko.com/api/v3/onchain/...` when `COINGECKO_API_TIER=pro` and `COINGECKO_API_KEY` are supplied):

- **Macro & Solana Ecosystem Benchmarks (CoinGecko v3):**
  - `GET /api/v3/global` — live global crypto market cap, 24h change, BTC/ETH/SOL dominance, 24h global volume.
  - `GET /api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem&order=volume_desc&price_change_percentage=1h,24h,7d` — Solana ecosystem price & liquidity benchmarks.
  - `GET /api/v3/search/trending` — cross-referenced global trending assets.
- **On-Chain Solana Long-Tail DEX Telemetry (GeckoTerminal v2 / CoinGecko Pro Onchain):**
  - `GET /networks/solana/trending_pools?include=base_token,quote_token,dex` — live top-20 trending Solana pools with reserves, FDV, 1h/6h/24h volume, and buy/sell/unique-trader transaction breakdowns.
  - `GET /networks/solana/new_pools?include=base_token,quote_token,dex` — newly deployed Solana DEX pools for real-time sniper-zone & rug-risk screening.
  - `GET /networks/solana/tokens/{mint}/pools?include=base_token,quote_token,dex` & `GET /networks/solana/pools/{address}` — instant lookup of any user-pasted Solana SPL token mint or pool address.
  - `GET /networks/solana/pools/{address}/ohlcv/hour?aggregate=1&limit=24` — 24h hourly candlestick history for candlestick rendering and realized hourly volatility (`σ`).
- **Resilience & Rate-Limit Engineering:**
  - Built-in 90s TTL cache + staggered request pacing + real live-captured timestamped fallback snapshot (`docs/data/snapshot.json`) so judges can evaluate immediately even under aggressive public API `HTTP 429` limits.
- **Attribution:** *"Data provided by CoinGecko"* is prominently displayed in the header, footer, CLI output, MCP responses, and exported Markdown/JSON Risk Dossiers per the CoinGecko Brand Attribution Guide.

---

## How Solana is Used

- **Solana Mainnet On-Chain DEX Coverage:** Directly ingests and audits Solana mainnet liquidity pools across **Raydium (AMM & CLMM)**, **Orca Whirlpools**, **Meteora (DLMM & DBC)**, and **PumpSwap / Pump.fun** via CoinGecko/GeckoTerminal's `solana` network endpoints.
- **SPL Mint & Pool Address Verification:** Strict Solana Base58 validation (`^[1-9A-HJ-NP-Za-km-z]{32,44}$`) automatically resolves any pasted Solana SPL mint address to its highest-liquidity Solana pool (or inspects a direct pool account address).
- **Solana Execution Routing Model:** Distinguishes direct USDC/USDT pools (1-hop) from SOL-quoted long-tail pools (2-hop `Token -> SOL -> USDC` routing) and applies venue-specific Solana DEX swap fee schedules.
- **Native Solana Deep-Link Action Flow:** Every audited pool links directly to **Solscan** (SPL token & pool account inspection), **GeckoTerminal Solana**, and **Jupiter Aggregator** (`https://jup.ag/swap/USDC-{mint}`) so traders can move from risk verification to execution in one click.

---

## Quick Start (Zero Dependencies)

### Prerequisites
- `Node.js >= 20` (tested on `Node.js v24.15.0`). **No `npm install` needed.**

### 1. Run Locally
```bash
git clone https://github.com/ngominhtam1998/longtail-sentinel.git
cd longtail-sentinel

# Optional: configure a CoinGecko Demo or Analyst/Pro key (never commit .env!)
cp .env.example .env

# Start local terminal server on http://127.0.0.1:4740/
node server.mjs
```

### 2. CLI Pre-Trade Guardrail & Autonomous Scout
```bash
# Audit any live Solana SPL mint (e.g. JUP), pool address, or ticker
node cli.mjs audit JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN --order 10000 --max-slippage 1.0 --policy balanced

# Export a Markdown or JSON Risk Dossier
node cli.mjs audit JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN --order 5000 --markdown

# Autonomous scout of live trending or newly launched Solana pools
node cli.mjs scout --feed trending --limit 12 --order 5000
node cli.mjs scout --feed new --limit 12 --order 5000

# Refresh local real timestamped CoinGecko + GeckoTerminal snapshot
node cli.mjs snapshot
```

> **Deterministic CLI Exit Codes** (ready for trading bots & CI pipelines):
> `0` = `TRADE` · `2` = `SPLIT-ROUTE` · `3` = `AVOID` · `1` = error

### 3. Model Context Protocol (MCP) Server for AI Trading Agents
Add LongTail Sentinel as a grounded stdio MCP tool server (`audit_solana_pool`, `scout_longtail_pools`, `compute_amm_slippage`):
```json
{
  "mcpServers": {
    "longtail-sentinel": {
      "command": "node",
      "args": ["/path/to/longtail-sentinel/src/mcp_server.mjs"]
    }
  }
}
```

### 4. Run Automated Test Suite (19/19 Passing)
```bash
node tests/run_tests.mjs
```

---

## Project Structure

```text
longtail-sentinel/
├── docs/                        # Static GitHub Pages Web Terminal (zero build step)
│   ├── index.html               # Institutional dark quant terminal UI
│   ├── css/styles.css           # Obsidian/emerald responsive stylesheet
│   ├── js/
│   │   ├── risk_engine.mjs      # 6-factor fragility score + x*y=k AMM math + TWAP slicer
│   │   ├── coingecko_client.mjs # Live CoinGecko v3 & GeckoTerminal v2 client + TTL cache
│   │   ├── agent_triage.mjs     # Autonomous TRADE/SPLIT-ROUTE/AVOID engine & dossier export
│   │   ├── charts.mjs           # Zero-dep SVG Fragility Radar, AMM Curve & OHLCV Candles
│   │   ├── formatters.mjs       # Solana Base58 validation & institutional formatters
│   │   └── app.mjs              # Interactive browser controller
│   ├── data/snapshot.json       # Real live-captured CoinGecko + GeckoTerminal fallback data
│   └── screenshots/             # Verified headless Chrome UI captures
├── src/
│   ├── env.mjs                  # Zero-dep .env loader & runtime config
│   └── mcp_server.mjs           # JSON-RPC 2.0 MCP stdio server for AI agents
├── tests/run_tests.mjs          # 19 automated end-to-end & mathematical verification tests
├── cli.mjs                      # CLI audit / scout / snapshot tool with guardrail exit codes
├── server.mjs                   # Zero-dep local HTTP server (port 4740) + optional API proxy
├── .env.example                 # Safe configuration template (no secrets)
└── LICENSE                      # MIT License
```

---

## Built for the Hackathon (December 2026)

100% of this codebase, mathematical engine, CLI, MCP server, and web terminal was designed and built from scratch starting **December 2026** for the CoinGecko × Superteam Long Tail Hackathon.

## License

MIT — see [LICENSE](LICENSE).

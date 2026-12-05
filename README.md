# TailCall

**Prediction markets on long-tail Solana tokens, resolved by evidence — not vibes.**

Anyone can create a binary market on a question TailScout can answer with
data: *"Will token X still hold at least $Y of pool liquidity in 7 days?"*
Stakes are devnet SOL in a parimutuel pool. At resolution time there is no
vote, no dispute window and no trusted admin: **TailScout** — an autonomous
due-diligence agent — re-fetches the token's CoinGecko data, re-scores it,
publishes the full evidence memo, and anchors the memo's SHA-256 on Solana
devnet. The outcome is whatever the anchored evidence says, and anyone can
re-hash the memo and check it against the chain.

Built for the Solana **Perps and Prediction Markets Hackathon** (Dec 2026)
as a new product layer on top of [TailScout](https://github.com/wildanhabibie/tailscout).
The hackathon brief names "resolution and oracles" and "tools for creating
markets" as prediction-market wedges — TailCall is exactly that wedge, with
a working market around it.

## How Solana is used

- **Market creation** — the market spec is canonicalised and SHA-256
  hashed; the hash is written to Solana devnet in a Memo-program
  transaction (`tailcall:v1:market:<id>:<specHash>:<ts>`), so the question
  can never be edited after stakes exist.
- **Stakes** — real devnet SOL transfers into a per-market vault address,
  each tagged with a Memo (`tailcall:v1:stake:<id>:<YES|NO>`).
- **Resolution** — the resolution memo's SHA-256 is anchored in another
  Memo transaction (`tailcall:v1:resolve:<id>:<memoHash>:<ts>`).
- **Settlement** — winners are paid from the vault by ordinary devnet SOL
  transfers, pro-rata to stake (parimutuel).

Every record is visible on Solana Explorer (devnet). Devnet SOL has no
monetary value; this is a working prototype of the full loop.

## What is new in the hackathon window

Everything under `src/markets/`, `src/server.ts` and the CLI in
`src/index.ts`: the market spec + hashing scheme, the parimutuel pool,
the vault/stake/settle chain layer, the resolution engine that turns a
TailScout run into a market outcome, and the web UI. Reused from
TailScout (same author, MIT): the CoinGecko client, scoring rules, scout
pipeline and memo writer under `src/coingecko/`, `src/scoring/`,
`src/scout/`, `src/report/`, and the Memo anchoring helper in
`src/solana/`.

## Run it

Requires Node ≥ 22. No API key is needed for the offline flow.

```bash
npm install
cp .env.example .env        # add a CoinGecko key for live resolution

# Create a market (offline; add anchoring by configuring a devnet keypair)
npm run markets -- create --mint <MINT> --symbol QI \
    --metric liquidity --threshold 10000 --hours 168 --no-anchor

npm run markets -- list

# Stake devnet SOL (needs a funded devnet keypair)
npm run markets -- stake --market <id> --side YES --sol 0.05 --keypair ./.keys/agent-devnet.json

# Resolve: runs TailScout on the mint, anchors the evidence, pays winners
npm run markets -- resolve --market <id>

# Browse markets and resolution records
npm run serve               # http://localhost:8787

npm test                    # unit tests (offline)
npm run typecheck
```

Metrics a market can use: `liquidity` (total pool reserves, USD),
`marketCap` (USD), `score` (TailScout's 0–100 risk score).

## Honest limitations

- Vaults are app-held devnet keypairs in this prototype, not a Solana
  program with PDAs. The roadmap is a program holding the vaults; the
  memo record layer and resolution flow are designed to survive that
  change unchanged.
- Market state lives in a local JSON store (`data/`, gitignored); the
  on-chain memo payloads are the audit trail.
- Resolution trusts CoinGecko data as fetched by TailScout — the memo
  shows every figure with its source endpoint, and the anchored hash
  makes the evidence itself tamper-evident after the fact.

## License

MIT

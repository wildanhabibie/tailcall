/**
 * Minimal read-only web UI: one server-rendered page listing markets,
 * pool-implied prices, and — for resolved markets — links to the
 * resolution memo's devnet anchor. No framework, no build step; the
 * point is a demo a judge can open and click through in seconds.
 *
 * Staking happens through the CLI in this prototype (wallets sign
 * locally); the page links every on-chain record to Solana Explorer.
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "./config.js";
import { loadStore, type Market } from "./markets/store.js";
import { describeSpec } from "./markets/spec.js";
import { impliedProbability, totalPool } from "./markets/pool.js";
import { explorerTxUrl } from "./markets/chain.js";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function marketHtml(m: Market): string {
  const yes = impliedProbability(m.stakes, "YES");
  const pool = (totalPool(m.stakes) / 1_000_000_000).toFixed(4);
  const parts = [
    `<section class="card">`,
    `<h2>${esc(describeSpec(m.spec))}</h2>`,
    `<p class="meta">market <code>${m.id}</code> · ${m.status} · pool ${pool} SOL (devnet)` +
      (yes === null ? "" : ` · implied YES <strong>${(yes * 100).toFixed(1)}%</strong>`) +
      `</p>`,
    `<p class="meta">spec hash <code>${m.specHash.slice(0, 16)}…</code> · vault <code>${m.vaultAddress}</code></p>`,
  ];
  if (m.creationTx) {
    parts.push(
      `<p><a href="${explorerTxUrl(m.creationTx)}">Market creation record on Solana Explorer</a></p>`,
    );
  }
  if (m.resolution) {
    const r = m.resolution;
    parts.push(
      `<p><strong>Resolved: ${r.outcome}</strong> — observed ${esc(m.spec.metric)} = ${r.observed}, TailScout score ${r.scoreTotal ?? "n/a"}</p>`,
    );
    if (r.anchorSignature) {
      parts.push(
        `<p><a href="${explorerTxUrl(r.anchorSignature)}">Resolution evidence anchor (memo SHA-256 ${r.memoHash.slice(0, 16)}…)</a></p>`,
      );
    }
  }
  parts.push(`</section>`);
  return parts.join("\n");
}

export async function serve(cfg: AppConfig, port: number): Promise<void> {
  const server = createServer(async (req, res) => {
    if (req.url === "/" || req.url === "/index.html") {
      const store = await loadStore(cfg.dataDir);
      const body = store.markets.map(marketHtml).join("\n") ||
        "<p>No markets yet.</p>";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><meta charset="utf-8">
<title>TailCall — prediction markets resolved by evidence</title>
<style>body{font-family:system-ui;max-width:760px;margin:2rem auto;padding:0 1rem}
.card{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}
.meta{color:#555;font-size:.9em}</style></head><body>
<h1>TailCall</h1>
<p>Prediction markets on long-tail Solana tokens, resolved by TailScout's
on-chain anchored due-diligence memos. Devnet prototype — devnet SOL only.</p>
${body}</body></html>`);
      return;
    }
    if (req.url?.startsWith("/resolution/")) {
      const file = path.basename(req.url.slice("/resolution/".length));
      try {
        const text = await readFile(
          path.join(cfg.dataDir, "resolutions", file),
          "utf8",
        );
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end(text);
      } catch {
        res.writeHead(404).end("not found");
      }
      return;
    }
    res.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) => server.listen(port, resolve));
  console.log(`TailCall UI on http://localhost:${port}`);
}

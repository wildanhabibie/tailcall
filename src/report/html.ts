/**
 * HTML view of a memo: same fetched figures as the Markdown version,
 * rendered as a standalone page with inline CSS (no external assets).
 */

import type { ScoutReport } from "../scout/pipeline.js";
import { volatilityStats, RULE_WEIGHTS } from "../scoring/rules.js";
import {
  fmtPct,
  fmtPrice,
  fmtUsd,
  type AnchorInfo,
  type MemoOptions,
} from "./memo.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderMemoHtml(
  report: ScoutReport,
  opts: MemoOptions,
  anchor: AnchorInfo | null,
  anchorNote?: string,
): string {
  const { facts: f, score } = report;
  const stats = volatilityStats(f.dailyCloses);
  const drivers = score.results
    .filter((r) => r.score !== null && r.score < 50)
    .sort((a, b) => (a.score ?? 0) - (b.score ?? 0));

  const ruleRows = score.results
    .map(
      (r) =>
        `<tr><td>${esc(r.rule)}</td><td>${r.score === null ? "unavailable" : r.score.toFixed(1)}</td><td>${RULE_WEIGHTS[r.rule] ?? 0}</td><td>${esc(r.note)}</td></tr>`,
    )
    .join("\n");

  const scoreColor =
    score.total === null
      ? "#666"
      : score.total >= 60
        ? "#1a7f37"
        : score.total >= 40
          ? "#bf8700"
          : "#cf222e";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>TailScout Memo — ${esc(f.name)} (${esc(f.symbol)})</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 820px; padding: 0 1rem; color: #1f2328; line-height: 1.5; }
  h1 { font-size: 1.5rem; } h2 { margin-top: 1.8rem; border-bottom: 1px solid #d0d7de; padding-bottom: .3rem; }
  table { border-collapse: collapse; width: 100%; } td, th { border: 1px solid #d0d7de; padding: .35rem .6rem; text-align: left; }
  .score { font-size: 1.6rem; font-weight: 700; color: ${scoreColor}; }
  code { background: #f6f8fa; padding: .1rem .3rem; border-radius: 4px; word-break: break-all; }
  .muted { color: #57606a; } footer { margin-top: 2rem; border-top: 1px solid #d0d7de; padding-top: 1rem; }
</style>
</head>
<body>
<h1>TailScout Memo — ${esc(f.name)} (${esc(f.symbol)})</h1>
<p class="muted">Mint: <code>${esc(f.mint)}</code><br>
Generated: ${esc(opts.generatedAt.toISOString())}<br>
Mode: ${opts.mode === "fixture" ? `fixture ("${esc(opts.fixtureName ?? "?")}") — recorded API responses, not live data` : "live CoinGecko API data"}<br>
Data by CoinGecko API</p>

<h2>Risk score</h2>
<p class="score">${score.total === null ? "Unscored" : `${score.total.toFixed(1)} / 100`} — ${esc(score.band)}</p>

<h2>Key figures</h2>
<table>
<tr><th>Figure</th><th>Value</th></tr>
<tr><td>Price</td><td>${fmtPrice(f.priceUsd)}</td></tr>
<tr><td>Market cap</td><td>${fmtUsd(f.marketCapUsd)}</td></tr>
<tr><td>Fully diluted valuation</td><td>${fmtUsd(f.fdvUsd)}</td></tr>
<tr><td>Volume (24h)</td><td>${fmtUsd(f.volume24hUsd)}</td></tr>
<tr><td>Price change (24h)</td><td>${fmtPct(f.change24hPct)}</td></tr>
<tr><td>Price change (7d)</td><td>${fmtPct(f.change7dPct)}</td></tr>
<tr><td>Total pool reserves</td><td>${fmtUsd(f.totalReserveUsd)} across ${f.poolCount} pool(s)</td></tr>
<tr><td>Top 10 holder share</td><td>${f.top10HolderSharePct === null ? "n/a (endpoint unavailable)" : `${f.top10HolderSharePct.toFixed(1)}%`}</td></tr>
${
  stats
    ? `<tr><td>30d daily volatility / max drawdown</td><td>${stats.dailyVolPct.toFixed(1)}% / ${stats.maxDrawdownPct.toFixed(1)}%</td></tr>`
    : ""
}
</table>

<h2>Rule breakdown</h2>
<table>
<tr><th>Rule</th><th>Score</th><th>Weight</th><th>Evidence note</th></tr>
${ruleRows}
</table>

<h2>Risk drivers</h2>
${
  drivers.length === 0
    ? "<p>No scored rule fell below 50 on this run.</p>"
    : `<ul>${drivers.map((d) => `<li><strong>${esc(d.rule)}</strong> (${(d.score ?? 0).toFixed(1)}): ${esc(d.note)}</li>`).join("")}</ul>`
}

<footer>
<h2>Onchain anchor (Solana devnet)</h2>
${
  anchor
    ? `<p>Memo SHA-256: <code>${esc(anchor.hash)}</code><br>
Anchor transaction: <code>${esc(anchor.signature)}</code><br>
Verify: <a href="${esc(anchor.explorerUrl)}">${esc(anchor.explorerUrl)}</a></p>`
    : `<p>Not anchored${anchorNote ? `: ${esc(anchorNote)}` : "."}</p>`
}
<p class="muted">TailScout is a hackathon research tool, not financial advice. Data by CoinGecko API.</p>
</footer>
</body>
</html>
`;
}

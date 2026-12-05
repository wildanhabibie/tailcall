/**
 * Memo writer.
 *
 * Deterministic template writer: it receives only fetched data and rule
 * evidence, and renders Markdown (plus an HTML view) in which every figure
 * carries a footnote marker resolving to the CoinGecko endpoint it came
 * from. No number is ever invented here — a figure that was not fetched is
 * printed as "n/a" with the reason.
 *
 * Anchor layout: the memo body ends, then a line with ANCHOR_MARKER, then
 * the footer (hash, devnet transaction signature, attribution). The SHA-256
 * anchor is computed over the body only (see memoBodyOf), so the footer can
 * carry the signature without invalidating the hash.
 */

import { EP } from "../coingecko/types.js";
import type { ScoutReport } from "../scout/pipeline.js";
import { volatilityStats, RULE_WEIGHTS } from "../scoring/rules.js";

export const ANCHOR_MARKER = "<!-- tailscout-anchor -->";

export interface MemoOptions {
  mode: "live" | "fixture";
  fixtureName?: string;
  generatedAt: Date;
}

export interface AnchorInfo {
  signature: string;
  hash: string;
  explorerUrl: string;
}

// ------------------------------------------------------------ formatting --

export function fmtUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  if (abs >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(v / 1_000).toFixed(2)}K`;
  return `$${v.toFixed(2)}`;
}

export function fmtPrice(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  if (v >= 1) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (v >= 0.01) return `$${v.toFixed(6)}`;
  return `$${Number(v.toPrecision(4))}`;
}

export function fmtPct(v: number | null, digits = 1): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}%`;
}

/** Footnote registry: endpoint string -> [n] marker, in first-use order. */
class Citer {
  private order: string[] = [];
  cite(endpoint: string): string {
    let idx = this.order.indexOf(endpoint);
    if (idx === -1) {
      this.order.push(endpoint);
      idx = this.order.length - 1;
    }
    return `[${idx + 1}]`;
  }
  list(): string[] {
    return this.order;
  }
}

// ----------------------------------------------------------------- body --

export function renderMemoBody(report: ScoutReport, opts: MemoOptions): string {
  const { facts: f, score } = report;
  const cite = new Citer();
  const lines: string[] = [];

  lines.push(`# TailScout Memo — ${f.name} (${f.symbol})`);
  lines.push("");
  lines.push(`- **Mint:** \`${f.mint}\``);
  lines.push(`- **Generated:** ${opts.generatedAt.toISOString()}`);
  lines.push(
    `- **Mode:** ${opts.mode === "fixture" ? `fixture ("${opts.fixtureName ?? "?"}") — recorded API responses, not live data` : "live CoinGecko API data"}`,
  );
  lines.push(`- **Resolved via:** ${report.resolvedVia}`);
  lines.push("- **Data by CoinGecko API**");
  lines.push("");

  lines.push("## Risk score");
  lines.push("");
  if (score.total !== null) {
    lines.push(`**${score.total.toFixed(1)} / 100 — ${score.band}**`);
  } else {
    lines.push(`**Unscored — ${score.band}**`);
  }
  const scoredCount = score.results.filter((r) => r.score !== null).length;
  lines.push("");
  lines.push(
    `Scored from ${scoredCount} of ${score.results.length} rules` +
      (score.unavailable.length > 0
        ? `; unavailable: ${score.unavailable.map((u) => u.rule).join(", ")}.`
        : "."),
  );
  lines.push("");

  lines.push("## Key figures");
  lines.push("");
  lines.push("| Figure | Value | Source |");
  lines.push("|---|---|---|");
  lines.push(`| Price | ${fmtPrice(f.priceUsd)} | ${cite.cite(EP.tokenInfo)} |`);
  lines.push(`| Market cap | ${fmtUsd(f.marketCapUsd)} | ${cite.cite(EP.tokenInfo)} |`);
  lines.push(`| Fully diluted valuation | ${fmtUsd(f.fdvUsd)} | ${cite.cite(EP.tokenInfo)} |`);
  lines.push(`| Volume (24h) | ${fmtUsd(f.volume24hUsd)} | ${cite.cite(EP.tokenInfo)} |`);
  lines.push(`| Price change (24h) | ${fmtPct(f.change24hPct)} | ${cite.cite(EP.tokenInfo)} |`);
  lines.push(`| Price change (7d) | ${fmtPct(f.change7dPct)} | ${cite.cite(EP.coinById)} |`);
  if (f.athUsd !== null && f.priceUsd !== null) {
    lines.push(
      `| All-time high | ${fmtPrice(f.athUsd)} (now ${((f.priceUsd / f.athUsd) * 100).toFixed(1)}% of ATH) | ${cite.cite(EP.coinById)} |`,
    );
  }
  lines.push("");

  lines.push("## Liquidity");
  lines.push("");
  lines.push(
    `- Total pool reserves: **${fmtUsd(f.totalReserveUsd)}** across ${f.poolCount} pool(s) ${cite.cite(EP.tokenPools)}`,
  );
  lines.push(
    `- Deepest pool reserves: **${fmtUsd(f.topPoolReserveUsd)}**, 24h volume ${fmtUsd(f.topPoolVolume24hUsd)} ${cite.cite(EP.tokenPools)}`,
  );
  lines.push(
    `- Oldest material pool age: ${f.oldestPoolAgeDays !== null ? `${f.oldestPoolAgeDays.toFixed(1)} days` : "n/a"} ${cite.cite(EP.tokenPools)}`,
  );
  lines.push("");

  lines.push("## Holder concentration");
  lines.push("");
  if (f.top10HolderSharePct !== null) {
    lines.push(
      `Top 10 holders control **${f.top10HolderSharePct.toFixed(1)}%** of supply ${cite.cite(EP.topHolders)}.`,
    );
  } else {
    lines.push(
      `Not available on this run (the top-holders endpoint needs an Analyst-tier key or was absent from the fixture set) ${cite.cite(EP.topHolders)}. The score was renormalised without it.`,
    );
  }
  lines.push("");

  lines.push("## History (30d)");
  lines.push("");
  const stats = volatilityStats(f.dailyCloses);
  if (stats) {
    const first = f.dailyCloses[0];
    const last = f.dailyCloses[f.dailyCloses.length - 1];
    const periodChange = first > 0 ? (last / first - 1) * 100 : null;
    lines.push(
      `- Daily closes: ${f.dailyCloses.length} points; period change ${fmtPct(periodChange)} ${cite.cite(EP.poolOhlcv)}`,
    );
    lines.push(
      `- Realised daily volatility: ${stats.dailyVolPct.toFixed(1)}%; max drawdown: ${stats.maxDrawdownPct.toFixed(1)}% ${cite.cite(EP.poolOhlcv)}`,
    );
  } else {
    lines.push(
      `- Not enough OHLCV history returned to compute volatility ${cite.cite(EP.poolOhlcv)}.`,
    );
  }
  lines.push("");

  if (report.comparables) {
    const c = report.comparables;
    lines.push(`## Comparables — category "${c.categoryName}"`);
    lines.push("");
    lines.push(
      `Median of ${c.sampleSize} other tokens in the category ${cite.cite(EP.coinMarkets)}: market cap ${fmtUsd(c.medianMarketCapUsd)}, 24h volume ${fmtUsd(c.medianVolume24hUsd)}, 24h change ${fmtPct(c.medianChange24hPct)}. This token: market cap ${fmtUsd(f.marketCapUsd)}, 24h volume ${fmtUsd(f.volume24hUsd)}, 24h change ${fmtPct(f.change24hPct)}.`,
    );
    lines.push("");
  }

  lines.push("## Rule breakdown");
  lines.push("");
  lines.push("| Rule | Score | Weight | Evidence note |");
  lines.push("|---|---|---|---|");
  for (const r of score.results) {
    lines.push(
      `| ${r.rule} | ${r.score === null ? "unavailable" : r.score.toFixed(1)} | ${RULE_WEIGHTS[r.rule] ?? 0} | ${r.note} |`,
    );
  }
  lines.push("");

  const drivers = score.results
    .filter((r) => r.score !== null && r.score < 50)
    .sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  lines.push("## Risk drivers");
  lines.push("");
  if (drivers.length === 0) {
    lines.push("No scored rule fell below 50 on this run.");
  } else {
    for (const d of drivers) {
      lines.push(`- **${d.rule}** (${(d.score ?? 0).toFixed(1)}): ${d.note}`);
    }
  }
  if (report.softFailures.length > 0) {
    lines.push("");
    lines.push(
      `Data gaps this run: ${report.softFailures.join("; ")}. Figures depending on them are marked n/a rather than estimated.`,
    );
  }
  lines.push("");

  lines.push("## Sources");
  lines.push("");
  cite.list().forEach((endpoint, i) => {
    lines.push(`${i + 1}. \`${endpoint}\` (CoinGecko API)`);
  });
  lines.push("");
  lines.push(
    "_TailScout is a hackathon research tool, not financial advice. Data by CoinGecko API._",
  );

  return lines.join("\n");
}

// ---------------------------------------------------------------- footer --

export function renderMemoFooter(
  anchor: AnchorInfo | null,
  anchorNote?: string,
): string {
  const lines: string[] = [ANCHOR_MARKER, "## Onchain anchor (Solana devnet)"];
  if (anchor) {
    lines.push("");
    lines.push(`- **Memo SHA-256:** \`${anchor.hash}\``);
    lines.push(`- **Anchor transaction:** \`${anchor.signature}\``);
    lines.push(`- **Verify:** ${anchor.explorerUrl}`);
    lines.push(
      "- Re-check locally: `npm run verify -- <tx-signature> --memo <memo-file>`",
    );
  } else {
    lines.push("");
    lines.push(
      `- Not anchored${anchorNote ? `: ${anchorNote}` : "."}`,
    );
  }
  lines.push("");
  lines.push("Data by CoinGecko API.");
  return lines.join("\n");
}

export function renderMemo(
  report: ScoutReport,
  opts: MemoOptions,
  anchor: AnchorInfo | null,
  anchorNote?: string,
): string {
  const body = renderMemoBody(report, opts);
  return `${body}\n\n${renderMemoFooter(anchor, anchorNote)}`;
}

/** Extract the hashed body from a full memo (everything before the marker). */
export function memoBodyOf(fullMemo: string): string {
  const idx = fullMemo.indexOf(ANCHOR_MARKER);
  if (idx === -1) return fullMemo.trim();
  return fullMemo.slice(0, idx).replace(/\s+$/, "");
}

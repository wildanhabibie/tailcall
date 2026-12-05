/**
 * TailCall CLI.
 *
 *   npm run markets -- create --mint <addr> --symbol QI --metric liquidity \
 *       --threshold 10000 --hours 168 [--no-anchor]
 *   npm run markets -- list
 *   npm run markets -- stake --market <id> --side YES --sol 0.05 --keypair <path>
 *   npm run markets -- resolve --market <id>
 *   npm run markets -- serve [--port 8787]
 *
 * create/list work fully offline (state in data/markets.json). stake and
 * resolve move devnet SOL and anchor records on Solana devnet.
 */

import { loadConfig } from "./config.js";
import { createMarket, resolveMarket, stakeOnMarket } from "./markets/engine.js";
import { describeSpec, type Metric } from "./markets/spec.js";
import { impliedProbability, sideTotal, totalPool } from "./markets/pool.js";
import { loadStore } from "./markets/store.js";
import { serve } from "./server.js";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function lamportsToSol(n: number): string {
  return (n / 1_000_000_000).toFixed(4);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const cfg = loadConfig();

  switch (command) {
    case "create": {
      const mint = flag(args, "mint");
      const symbol = flag(args, "symbol") ?? "TOKEN";
      const metric = (flag(args, "metric") ?? "liquidity") as Metric;
      const threshold = Number(flag(args, "threshold"));
      const hours = Number(flag(args, "hours") ?? "168");
      if (!mint || !Number.isFinite(threshold)) {
        throw new Error("create needs --mint and a numeric --threshold");
      }
      const market = await createMarket(
        cfg,
        {
          mint,
          symbol,
          metric,
          threshold,
          resolveAt: Math.floor(Date.now() / 1000) + Math.round(hours * 3600),
        },
        { anchor: !args.includes("--no-anchor") },
      );
      console.log(`Market ${market.id} created`);
      console.log(`  ${describeSpec(market.spec)}`);
      console.log(`  vault: ${market.vaultAddress}`);
      console.log(`  creation tx: ${market.creationTx ?? "(not anchored)"}`);
      break;
    }
    case "list": {
      const store = await loadStore(cfg.dataDir);
      if (store.markets.length === 0) {
        console.log("No markets yet. Create one with the `create` command.");
        break;
      }
      for (const m of store.markets) {
        const yes = impliedProbability(m.stakes, "YES");
        console.log(
          `${m.id} [${m.status}] ${describeSpec(m.spec)}\n` +
            `  pool ${lamportsToSol(totalPool(m.stakes))} SOL ` +
            `(YES ${lamportsToSol(sideTotal(m.stakes, "YES"))} / NO ${lamportsToSol(sideTotal(m.stakes, "NO"))})` +
            (yes === null ? "" : ` — implied YES ${(yes * 100).toFixed(1)}%`) +
            (m.resolution
              ? `\n  resolved: ${m.resolution.outcome}, anchor ${m.resolution.anchorSignature ?? "none"}`
              : ""),
        );
      }
      break;
    }
    case "stake": {
      const marketId = flag(args, "market");
      const side = flag(args, "side");
      const sol = Number(flag(args, "sol"));
      const keypair = flag(args, "keypair") ?? cfg.solana.keypairPath;
      if (!marketId || (side !== "YES" && side !== "NO") || !Number.isFinite(sol)) {
        throw new Error("stake needs --market, --side YES|NO and a numeric --sol");
      }
      const stake = await stakeOnMarket(cfg, marketId, side, sol, keypair);
      console.log(`Staked ${sol} SOL on ${side} in market ${marketId}`);
      console.log(`  tx: ${stake.txSignature}`);
      break;
    }
    case "resolve": {
      const marketId = flag(args, "market");
      if (!marketId) throw new Error("resolve needs --market <id>");
      const market = await resolveMarket(cfg, marketId);
      console.log(`Market ${marketId} resolved: ${market.resolution?.outcome}`);
      console.log(`  memo: data/resolutions/${market.resolution?.memoFile}`);
      console.log(`  anchor tx: ${market.resolution?.anchorSignature ?? "none"}`);
      break;
    }
    case "serve": {
      const port = Number(flag(args, "port") ?? "8787");
      await serve(cfg, port);
      break;
    }
    default:
      console.log(
        "Usage: create | list | stake | resolve | serve  (see header of src/index.ts)",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

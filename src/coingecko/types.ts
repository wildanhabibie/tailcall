/**
 * Typed shapes for the CoinGecko responses TailScout consumes, plus the
 * canonical endpoint strings used as evidence citations in every report.
 *
 * The onchain endpoints return JSON:API-style resources whose numeric fields
 * are frequently strings; the pipeline normalises them into ScoutFacts (see
 * src/scoring/rules.ts) before anything is scored or printed.
 *
 * Data by CoinGecko API.
 */

/** Canonical endpoint labels. These strings are what memos cite. */
export const EP = {
  search: "GET /search",
  onchainSearch: "GET /onchain/search",
  coinById: "GET /coins/{id}",
  coinMarkets: "GET /coins/markets",
  categoriesList: "GET /coins/categories/list",
  tokenInfo: "GET /onchain/networks/solana/tokens/{mint}",
  tokenPools: "GET /onchain/networks/solana/tokens/{mint}/pools",
  topHolders: "GET /onchain/networks/solana/tokens/{mint}/top_holders",
  poolOhlcv: "GET /onchain/networks/solana/pools/{pool}/ohlcv/day",
  newPools: "GET /onchain/networks/solana/new_pools",
  multiTokenInfo: "GET /onchain/networks/solana/tokens/multi/{mints}",
} as const;

/** Result of a plan-gated call: data, or a soft "unavailable" with a reason. */
export type Gate<T> =
  | { available: true; data: T }
  | { available: false; reason: string };

export interface CgSearchCoin {
  id: string;
  name: string;
  symbol: string;
  market_cap_rank?: number | null;
  thumb?: string;
}

export interface CgSearchResponse {
  coins: CgSearchCoin[];
}

export interface OnchainSearchToken {
  address: string;
  name: string;
  symbol: string;
  network?: string;
  gtScore?: number | null;
}

export interface TokenInfoAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  image_url?: string | null;
  coingecko_coin_id?: string | null;
  price_usd?: string | number | null;
  fdv_usd?: string | number | null;
  market_cap_usd?: string | number | null;
  total_supply?: string | number | null;
  circulating_supply?: string | number | null;
  gt_score?: number | null;
  volume_usd?: { h24?: string | number | null } | null;
  price_change_percentage?: {
    m5?: string | number | null;
    h1?: string | number | null;
    h6?: string | number | null;
    h24?: string | number | null;
  } | null;
}

export interface TokenInfoResponse {
  data: {
    id: string;
    type: string;
    attributes: TokenInfoAttributes;
    relationships?: {
      top_pool?: { data?: { id?: string } | null } | null;
    } | null;
  };
}

export interface PoolAttributes {
  address: string;
  name: string;
  pool_created_at?: string | null;
  reserve_in_usd?: string | number | null;
  base_token_price_usd?: string | number | null;
  quote_token_price_usd?: string | number | null;
  volume_usd?: { h24?: string | number | null } | null;
  price_change_percentage?: { h24?: string | number | null } | null;
  transactions?: {
    h24?: { buys?: number; sells?: number; buyers?: number; sellers?: number };
  } | null;
}

export interface PoolResource {
  id: string;
  type: string;
  attributes: PoolAttributes;
  relationships?: {
    base_token?: { data?: { id?: string } | null } | null;
    quote_token?: { data?: { id?: string } | null } | null;
  } | null;
}

export interface PoolListResponse {
  data: PoolResource[];
  included?: Array<{
    id: string;
    type: string;
    attributes: TokenInfoAttributes;
  }>;
}

export interface TopHolderEntry {
  rank?: number;
  address?: string;
  label?: string | null;
  /** Share of supply held, in percent (0-100); the live API sends a string. */
  percentage?: string | number | null;
  amount?: string | number | null;
  value?: string | number | null;
}

/**
 * Live shape of GET /onchain/networks/solana/tokens/{mint}/top_holders
 * (verified against the Analyst plan on 2026-12-05): a single object whose
 * attributes carry the holder list — NOT an array of holder objects.
 */
export interface TopHoldersResponse {
  data: {
    id?: string;
    type?: string;
    attributes?: {
      last_updated_at?: string;
      holders?: TopHolderEntry[];
    };
  };
}

export interface OhlcvResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      /** Rows: [unixTsSeconds, open, high, low, close, volumeUsd], newest first. */
      ohlcv_list: Array<[number, number, number, number, number, number]>;
    };
  };
}

export interface CoinByIdResponse {
  id: string;
  symbol: string;
  name: string;
  asset_platform_id?: string | null;
  categories?: string[];
  market_data?: {
    current_price?: { usd?: number };
    market_cap?: { usd?: number };
    fully_diluted_valuation?: { usd?: number };
    total_volume?: { usd?: number };
    ath?: { usd?: number };
    ath_date?: { usd?: string };
    price_change_percentage_24h?: number;
    price_change_percentage_7d?: number;
  };
}

export interface CoinMarketRow {
  id: string;
  symbol: string;
  name: string;
  current_price?: number;
  market_cap?: number | null;
  total_volume?: number | null;
  price_change_percentage_24h?: number | null;
}

export interface CategoryListEntry {
  category_id: string;
  name: string;
}

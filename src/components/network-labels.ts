export const NETWORKS = ["Base", "Arbitrum", "Ethereum", "Optimism", "BNB Chain", "Polygon", "Avalanche", "Linea", "Unichain", "Sonic", "Scroll", "Berachain", "World Chain", "Robinhood", "NEAR", "Solana"] as const;

export const NETWORK_LABEL = NETWORKS.join(" · ");

/**
 * The header line under the logo. Thirteen names do not fit beside a logo, so it names the
 * two settlement chains and counts the rest; the full list is its hover title and in the footer.
 */
export const NETWORK_SHORT = `Base · Solana · +${NETWORKS.length - 2} chains`;
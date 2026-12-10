export interface WalletConfig {
  label: string;
  address: string;
}

export type WalletConfigResult =
  | { isValid: true; wallets: readonly WalletConfig[] }
  | { isValid: false; errors: readonly string[] };

const MAX_WALLETS = 5;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

// The single editable list: change these addresses to monitor different wallets.
const CONFIGURED_WALLETS: readonly WalletConfig[] = [
  { label: 'Trader 1', address: '0xf5d81a135f756ca16544e53c20fc20643ec3ad53' },
  { label: 'Trader 2', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' },
  { label: 'Trader 3', address: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00' },
  { label: 'Trader 4', address: '0x7b7f72a28fe109fa703eeed7984f2a8a68fedee2' },
  { label: 'Trader 5', address: '0xfc667adba8d4837586078f4fdcdc29804337ca06' },
];

export function validateWalletConfig(entries: readonly WalletConfig[]): WalletConfigResult {
  const errors: string[] = [];
  const wallets: WalletConfig[] = [];
  const seenAddresses = new Set<string>();

  if (entries.length === 0 || entries.length > MAX_WALLETS) {
    errors.push(`Configure between 1 and ${MAX_WALLETS} wallets (found ${entries.length}).`);
  }

  for (const entry of entries) {
    if (entry.label.trim() === '') {
      errors.push(`Wallet ${entry.address} has an empty label.`);
    }
    if (!ADDRESS_PATTERN.test(entry.address)) {
      errors.push(`"${entry.label}" has an invalid address: ${entry.address}`);
      continue;
    }
    const address = entry.address.toLowerCase();
    if (seenAddresses.has(address)) {
      errors.push(`"${entry.label}" duplicates an address that is already configured.`);
      continue;
    }
    seenAddresses.add(address);
    wallets.push({ label: entry.label, address });
  }

  if (errors.length > 0) {
    return { isValid: false, errors };
  }
  return { isValid: true, wallets };
}

export const walletConfig = validateWalletConfig(CONFIGURED_WALLETS);

export function findWallet(address: string): WalletConfig | undefined {
  if (!walletConfig.isValid) {
    return undefined;
  }
  const normalizedAddress = address.toLowerCase();
  return walletConfig.wallets.find((wallet) => wallet.address === normalizedAddress);
}

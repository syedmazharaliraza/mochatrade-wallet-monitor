import { findWallet, validateWalletConfig, walletConfig } from './wallets';

const addressA = '0xf5d81a135f756ca16544e53c20fc20643ec3ad53';
const addressB = '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3';

function walletsNumbered(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    label: `W${index}`,
    address: `0x${index.toString(16).padStart(40, '0')}`,
  }));
}

describe('validateWalletConfig', () => {
  it('normalizes valid addresses to lowercase', () => {
    const result = validateWalletConfig([
      { label: 'A', address: addressA.toUpperCase().replace('0X', '0x') },
    ]);
    expect(result).toEqual({ isValid: true, wallets: [{ label: 'A', address: addressA }] });
  });

  it.each([
    ['too short', '0x1234'],
    ['no prefix', addressA.slice(2)],
    ['non-hex', `0x${'z'.repeat(40)}`],
    ['too long', `${addressA}00`],
    ['empty', ''],
  ])('rejects an address that is %s', (_name, address) => {
    const result = validateWalletConfig([{ label: 'A', address }]);
    expect(result.isValid).toBe(false);
    if (!result.isValid) expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects a duplicate address regardless of letter case', () => {
    const result = validateWalletConfig([
      { label: 'A', address: addressA },
      { label: 'B', address: addressA.replace('f5d8', 'F5D8') },
    ]);
    expect(result.isValid).toBe(false);
  });

  it('rejects more than 5 wallets and accepts exactly 5', () => {
    expect(validateWalletConfig(walletsNumbered(6)).isValid).toBe(false);
    expect(validateWalletConfig(walletsNumbered(5)).isValid).toBe(true);
  });

  it('rejects an empty list', () => {
    expect(validateWalletConfig([]).isValid).toBe(false);
  });

  it('keeps distinct addresses in order', () => {
    const result = validateWalletConfig([
      { label: 'A', address: addressA },
      { label: 'B', address: addressB },
    ]);
    expect(result.isValid && result.wallets.map((w) => w.address)).toEqual([addressA, addressB]);
  });
});

describe('shipped wallet config', () => {
  it('is valid and holds the five monitored wallets', () => {
    expect(walletConfig.isValid).toBe(true);
    if (walletConfig.isValid) expect(walletConfig.wallets).toHaveLength(5);
  });

  it('finds a wallet by address in any letter case and returns undefined for unknown ones', () => {
    expect(findWallet(addressA.toUpperCase().replace('0X', '0x'))?.address).toBe(addressA);
    expect(findWallet('0x0000000000000000000000000000000000000001')).toBeUndefined();
    expect(findWallet('nonsense')).toBeUndefined();
  });
});

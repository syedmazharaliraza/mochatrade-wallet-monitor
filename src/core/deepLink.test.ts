import { redirectSystemPath } from '../../app/+native-intent';
import {
  clearPendingHref,
  parseWalletLink,
  pendingLinkStore,
  setPendingHref,
  type LinkTarget,
} from './deepLink';
import { trader1Address } from '../../test/fixtures';

const mixedCase = '0xF5D81a135F756ca16544E53c20FC20643ec3AD53';
const lower = mixedCase.toLowerCase();
const wallet: LinkTarget = { kind: 'wallet', address: lower };
const invalid: LinkTarget = { kind: 'invalid' };

describe('parseWalletLink', () => {
  it.each([
    ['custom scheme, mixed case address', `walletdemo://wallets/${mixedCase}`],
    ['custom scheme, upper-case scheme', `WALLETDEMO://wallets/${mixedCase}`],
    ['triple-slash form', `walletdemo:///wallets/${mixedCase}`],
    ['plain absolute path', `/wallets/${mixedCase}`],
    ['path without leading slash', `wallets/${mixedCase}`],
    ['trailing slash', `walletdemo://wallets/${mixedCase}/`],
    ['query string', `walletdemo://wallets/${mixedCase}?next=https://evil.com`],
    ['fragment', `/wallets/${mixedCase}#section`],
    ['query and fragment', `walletdemo://wallets/${mixedCase}?a=1#b`],
  ])('accepts %s and lowercases the address', (_name, input) => {
    expect(parseWalletLink(input)).toEqual(wallet);
  });

  it('accepts the fixture wallet address', () => {
    expect(parseWalletLink(`/wallets/${trader1Address}`)).toEqual({
      kind: 'wallet',
      address: trader1Address,
    });
  });

  it.each([['walletdemo://'], ['walletdemo:///'], ['/'], ['']])('treats %j as home', (input) => {
    expect(parseWalletLink(input)).toEqual({ kind: 'home' });
  });

  it.each([
    ['too short', `walletdemo://wallets/${mixedCase.slice(0, -1)}`],
    ['too long', `walletdemo://wallets/${mixedCase}0`],
    ['non-hex digit', `walletdemo://wallets/0x${'g'.repeat(40)}`],
    ['missing 0x', `walletdemo://wallets/${lower.slice(2)}`],
    ['another host', `walletdemo://evil.com/wallets/${lower}`],
    ['https URL', `https://evil.com/wallets/${lower}`],
    ['http URL', `http://evil.com/wallets/${lower}`],
    ['javascript scheme', 'javascript:alert(1)'],
    ['javascript scheme with address', `javascript://wallets/${lower}`],
    ['data scheme', 'data:text/html,<script>1</script>'],
    ['protocol-relative', '//evil.com'],
    ['protocol-relative with path', `//evil.com/wallets/${lower}`],
    ['whitespace only', '   '],
    ['padded address', `/wallets/ ${lower}`],
    ['trailing space', `/wallets/${lower} `],
    ['parent traversal', `/wallets/../${lower}`],
    ['traversal before section', `/../wallets/${lower}`],
    ['encoded slash', `/wallets%2F${lower}`],
    ['encoded address', `/wallets/%30x${lower.slice(2)}`],
    ['extra segment', `/wallets/${lower}/extra`],
    ['other section', `/settings/${lower}`],
    ['section only', '/wallets'],
    ['double section', `/wallets/wallets/${lower}`],
    ['newline in address', `/wallets/${lower}\n`],
    ['backslashes', `\\wallets\\${lower}`],
    ['very long', `/wallets/${'a'.repeat(100_000)}`],
  ])('rejects %s', (_name, input) => {
    expect(parseWalletLink(input)).toEqual(invalid);
  });

  it('never throws on odd input', () => {
    const inputs = [
      '\u0000',
      '%',
      '%E0%A4%A',
      '://',
      'a://',
      '0x',
      '🙂'.repeat(10_000),
      `walletdemo://wallets/${lower}?${'%'.repeat(50_000)}`,
      '\uD800',
    ];
    for (const input of inputs) {
      expect(() => parseWalletLink(input)).not.toThrow();
    }
  });
});

describe('pending destination', () => {
  afterEach(() => clearPendingHref());

  it('keeps a validated wallet destination as an internal href', () => {
    setPendingHref(`walletdemo://wallets/${mixedCase}?x=1`);
    expect(pendingLinkStore.getState().pendingHref).toBe(`/wallets/${lower}`);
  });

  it.each([
    ['https://evil.com'],
    ['javascript:alert(1)'],
    ['//evil.com'],
    ['/settings'],
    ['/'],
    [''],
    ['/wallets/0x123'],
    [`walletdemo://evil.com/wallets/${lower}`],
  ])('ignores %j', (input) => {
    setPendingHref(input);
    expect(pendingLinkStore.getState().pendingHref).toBeNull();
  });

  it('does not replace a remembered destination with an invalid one', () => {
    setPendingHref(`/wallets/${lower}`);
    setPendingHref('https://evil.com');
    expect(pendingLinkStore.getState().pendingHref).toBe(`/wallets/${lower}`);
  });

  it('is cleared by clearPendingHref', () => {
    setPendingHref(`/wallets/${lower}`);
    clearPendingHref();
    expect(pendingLinkStore.getState().pendingHref).toBeNull();
  });
});

describe('native intent redirect', () => {
  function redirect(path: string): string {
    return redirectSystemPath({ path, initial: true });
  }

  it('maps a wallet link to the internal lowercase route', () => {
    expect(redirect(`walletdemo://wallets/${mixedCase}`)).toBe(`/wallets/${lower}`);
  });

  it('maps an empty link to the home route', () => {
    expect(redirect('walletdemo://')).toBe('/');
  });

  it.each([
    ['https://evil.com'],
    ['javascript:alert(1)'],
    ['//evil.com'],
    [`walletdemo://evil.com/wallets/${lower}`],
    ['/wallets/nope'],
    ['/settings'],
    ['/inbox'],
    ['x'.repeat(100_000)],
  ])('never returns an external or unvalidated route for %j', (path) => {
    const result = redirect(path);
    expect(result).toMatch(/^\/[^/]/);
    expect(result).not.toMatch(/^\/\//);
    expect(result).not.toContain('://');
    expect(
      ['/', '/link-not-found'].includes(result) || /^\/wallets\/0x[0-9a-f]{40}$/.test(result),
    ).toBe(true);
  });

  it('does not throw when given a non-string path', () => {
    const malformed = { path: undefined, initial: false } as unknown as {
      path: string;
      initial: boolean;
    };
    expect(() => redirectSystemPath(malformed)).not.toThrow();
  });
});

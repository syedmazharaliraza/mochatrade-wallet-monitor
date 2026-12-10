import { createStore, useStore } from 'zustand';
import { ADDRESS_PATTERN } from '../config/wallets';

export type WalletHref = `/wallets/${string}`;

export type LinkTarget =
  { kind: 'wallet'; address: string } | { kind: 'home' } | { kind: 'invalid' };

const APP_SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i;
const APP_SCHEME = 'walletdemo';
const WALLETS_SEGMENT = 'wallets';

export function walletHref(address: string): WalletHref {
  return `/wallets/${address}`;
}

// Custom-scheme URLs put `wallets` in the host position (`walletdemo://wallets/<addr>`), so the
// scheme is removed first and what is left is read as a path either way. Only the address
// survives: query and fragment are dropped, so a link can never carry anything else into the app.
export function parseWalletLink(input: string): LinkTarget {
  const withoutSuffix = input.split(/[?#]/, 1)[0] ?? '';
  let path = withoutSuffix;
  const schemeMatch = APP_SCHEME_PATTERN.exec(withoutSuffix);
  if (schemeMatch !== null) {
    if (schemeMatch[1]?.toLowerCase() !== APP_SCHEME) {
      return { kind: 'invalid' };
    }
    path = schemeMatch[2] ?? '';
  }

  const trimmedPath = path.replace(/^\/+|\/+$/g, '');
  if (trimmedPath === '') {
    return { kind: 'home' };
  }
  const segments = trimmedPath.split('/');
  const [section, address] = segments;
  if (segments.length !== 2 || section !== WALLETS_SEGMENT) {
    return { kind: 'invalid' };
  }
  if (address === undefined || !ADDRESS_PATTERN.test(address)) {
    return { kind: 'invalid' };
  }
  return { kind: 'wallet', address: address.toLowerCase() };
}

interface PendingLinkState {
  pendingHref: WalletHref | null;
}

export const pendingLinkStore = createStore<PendingLinkState>(() => ({ pendingHref: null }));

// Only a validated wallet destination can be remembered, so whatever sign-in later navigates to
// is an internal route by construction.
export function setPendingHref(href: string): void {
  const target = parseWalletLink(href);
  if (target.kind === 'wallet') {
    pendingLinkStore.setState({ pendingHref: walletHref(target.address) });
  }
}

export function clearPendingHref(): void {
  pendingLinkStore.setState({ pendingHref: null });
}

export function usePendingHref(): WalletHref | null {
  return useStore(pendingLinkStore, (state) => state.pendingHref);
}

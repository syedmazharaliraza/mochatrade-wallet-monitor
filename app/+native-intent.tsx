import { parseWalletLink, walletHref } from '../src/core/deepLink';

const LINK_NOT_FOUND_PATH = '/link-not-found';

// Every incoming system URL is rewritten to an internal route here, so nothing but a validated
// wallet address can reach the router from outside the app.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const target = parseWalletLink(path);
    switch (target.kind) {
      case 'wallet':
        return walletHref(target.address);
      case 'home':
        return '/';
      case 'invalid':
        return LINK_NOT_FOUND_PATH;
    }
  } catch {
    return '/';
  }
}

import { parseFills, type ParsedFills } from './fills';

const INFO_URL = 'https://api.hyperliquid.xyz/info';

// A 429 answers with the body `null`, so any failure must throw instead of reading as "no fills".
export async function fetchUserFills(address: string, signal: AbortSignal): Promise<ParsedFills> {
  const response = await fetch(INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'userFills', user: address }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`userFills failed with HTTP ${response.status}`);
  }
  const body: unknown = await response.json();
  if (!Array.isArray(body)) {
    throw new Error('userFills returned a body that is not an array');
  }
  return parseFills(body);
}

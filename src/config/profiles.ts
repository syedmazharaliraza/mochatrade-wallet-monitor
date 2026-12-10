export interface Profile {
  id: string;
  name: string;
}

// Local demo identities only: they separate stored alert state and carry no credentials.
export const PROFILES: readonly Profile[] = [
  { id: 'alice', name: 'Demo user A' },
  { id: 'bob', name: 'Demo user B' },
];

export function findProfile(id: string): Profile | undefined {
  return PROFILES.find((profile) => profile.id === id);
}

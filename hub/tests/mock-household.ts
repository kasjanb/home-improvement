import type { HouseholdContext } from '../src/households';

export const ourHome = '00000000-0000-4000-8000-000000000001';

export function householdContext(user: string, member: boolean, overrides: Partial<HouseholdContext> = {}): HouseholdContext {
  return {
    status: member ? 'member' : 'none',
    household: member ? { id: ourHome, name: 'Our home' } : null,
    role: member ? 'owner' : null,
    me: { id: user, preferred_name: null, display_name: 'Alice Example' },
    members: member ? [{ id: user, display_name: 'Alice Example', role: 'owner', joined_at: '2026-01-01T00:00:00Z', me: true }] : [],
    platformAdmin: false,
    invitesEnabled: false,
    ...overrides,
  };
}

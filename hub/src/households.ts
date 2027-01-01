import type { SupabaseClient } from '@home-improvement/shared/auth';

export type Role = 'owner' | 'member';
export type Household = { id: string; name: string };
export type Member = { id: string; display_name: string; role: Role; joined_at: string; me: boolean };
export type HouseholdContext = {
  status: 'member' | 'none' | 'disabled';
  household: Household | null;
  role: Role | null;
  me: { id: string; preferred_name: string | null; display_name: string };
  members: Member[];
  platformAdmin: boolean;
  invitesEnabled: boolean;
};

export type Invite = { id: string; status: 'open' | 'used' | 'revoked' | 'expired'; expires_at: string; created_at: string };
export type NewInvite = { id: string; code: string; expires_at: string };

const errors: Record<string, string> = {
  HH001: 'Household invites are turned off right now.',
  HH010: 'Your session ended. Sign in again to continue.',
  HH011: 'Only household owners can do that.',
  HH012: 'Only the platform admin can do that.',
  HH014: 'Too many invite checks today. Try again tomorrow.',
  HH015: 'You already belong to a household. You can only belong to one.',
  HH016: 'A household must keep at least one owner.',
  HH017: 'You no longer have access to this household.',
  HH018: 'There are already 10 open invites. Revoke one before making another.',
  HH019: 'This item is no longer available. Reload and try again.',
  HH020: 'Check the names or values you entered and try again.',
  MP001: 'This recipe is no longer available for that action.',
  MP004: 'That tag already exists.',
  '22023': 'Check the names or values you entered and try again.',
  '42501': 'You no longer have permission to do that.',
};

export async function rpc<T>(db: SupabaseClient, name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    console.error(`${name} failed`, error.code);
    throw new Error(errors[error.code] ?? 'Couldn’t complete this request. Check your connection and try again.');
  }
  return data;
}

export const invalidInvite = 'This invite link doesn’t work. Ask for a new one.';

export function joinCode(hash: string) {
  return /^#\/join\/([A-Za-z0-9_-]{43})$/.exec(hash)?.[1];
}

export function inviteLink(code: string) {
  return `${location.origin}${location.pathname}#/join/${code}`;
}

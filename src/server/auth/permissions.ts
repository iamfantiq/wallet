export const PERMISSIONS = [
  'cards.view',
  'cards.redeem',
  'cards.issue',
  'cards.renew',
  'cards.complimentary',
  'cards.suspend',
  'cards.replace',
  'cards.resend',
  'cards.reverse',
  'cards.reports',
  // Never part of a role. Each has to be granted to a person.
  'cards.adjust',
  'cards.batch',
  'cards.refund',
  'cards.export',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const RECEPTION: Permission[] = ['cards.view', 'cards.redeem'];
const ROLES: Record<'reception' | 'manager', Permission[]> = {
  reception: RECEPTION,
  manager: [
    ...RECEPTION,
    'cards.issue',
    'cards.renew',
    'cards.complimentary',
    'cards.suspend',
    'cards.replace',
    'cards.resend',
    'cards.reverse',
    'cards.reports',
  ],
};
export const GRANTABLE = new Set<string>(['cards.adjust', 'cards.batch', 'cards.refund', 'cards.export']);

export function permissionsOf(role: 'reception' | 'manager', extra: string[]): Set<Permission> {
  // A grant widens a manager only. A grant left on a reception account has no effect.
  const granted = role === 'manager' ? extra.filter((p): p is Permission => GRANTABLE.has(p)) : [];
  return new Set([...ROLES[role], ...granted]);
}

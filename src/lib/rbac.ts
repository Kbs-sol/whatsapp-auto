export type Role = 'owner' | 'manager' | 'agent' | 'viewer'
export const ROLES: Role[] = ['viewer', 'agent', 'manager', 'owner']

/** Minimum role per permission. One table, so access rules are reviewable in one place. */
export const PERMISSIONS = {
  'tenant.read': 'viewer',
  'inbox.read': 'viewer',
  'inbox.reply': 'agent',
  'contacts.write': 'agent',
  'contacts.erase': 'manager',
  'catalog.write': 'manager',
  'flows.write': 'manager',
  'settings.write': 'manager',
  'audit.read': 'manager',
  'whatsapp.connect': 'owner',
  'payments.write': 'owner',
  'members.manage': 'owner',
  'billing.manage': 'owner',
  'data.export': 'owner',
  'data.erase': 'owner',
} as const satisfies Record<string, Role>

export type Permission = keyof typeof PERMISSIONS

export function roleRank(r: Role): number {
  return ROLES.indexOf(r)
}

export function can(role: Role, perm: Permission): boolean {
  return roleRank(role) >= roleRank(PERMISSIONS[perm])
}

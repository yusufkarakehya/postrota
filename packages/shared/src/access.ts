export const PERMISSIONS = {
  'organization:read': 'View organization',
  'organization:update': 'Update organization settings',
  'members:read': 'View members and invitations',
  'members:manage': 'Invite, update and remove members',
  'projects:read': 'View projects',
  'projects:manage': 'Create, update and archive projects',
  'api_keys:read': 'View API keys',
  'api_keys:manage': 'Create, rotate and revoke API keys',
  'providers:read': 'View email providers',
  'providers:manage': 'Create, update, test and delete email providers',
  'domains:read': 'View domains and senders',
  'domains:manage': 'Create, verify and delete domains and senders',
  'emails:read': 'View emails, queues and statistics',
  'emails:manage': 'Cancel, retry and settle emails',
  'templates:read': 'View templates',
  'templates:manage': 'Create, publish and delete templates',
  'suppressions:read': 'View the suppression list',
  'suppressions:manage': 'Change the suppression list',
  'webhooks:read': 'View webhooks and their deliveries',
  'webhooks:manage': 'Create, update and delete webhooks',
  'audit_logs:read': 'View audit logs',
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;

export const ROLE_KEYS = ['owner', 'admin', 'developer', 'viewer'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

const ALL = Object.keys(PERMISSIONS) as PermissionKey[];

/** Seeded into the database, which is what the API reads at runtime. */
export const ROLES: Record<RoleKey, { name: string; permissions: PermissionKey[] }> = {
  owner: { name: 'Owner', permissions: ALL },
  admin: { name: 'Admin', permissions: ALL },
  developer: {
    name: 'Developer',
    permissions: [
      'organization:read',
      'members:read',
      'projects:read',
      'projects:manage',
      'api_keys:read',
      'api_keys:manage',
      'providers:read',
      'domains:read',
      'emails:read',
      'emails:manage',
      'templates:read',
      'templates:manage',
      'suppressions:read',
      'webhooks:read',
      'webhooks:manage',
    ],
  },
  viewer: {
    name: 'Viewer',
    permissions: [
      'organization:read',
      'members:read',
      'projects:read',
      'api_keys:read',
      'providers:read',
      'domains:read',
      'emails:read',
      'templates:read',
      'suppressions:read',
      'webhooks:read',
    ],
  },
};

export const API_KEY_SCOPES = [
  'emails:send',
  'emails:read',
  'templates:read',
  'templates:write',
  'domains:read',
  'stats:read',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

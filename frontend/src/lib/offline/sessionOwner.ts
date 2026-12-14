/**
 * Tracks the currently authenticated `(tenantSlug, userId)` in memory so
 * offline IndexedDB reads/writes and localStorage preferences are strictly
 * scoped to the active session and never cross tenant or user boundaries
 * on shared field devices.
 */
export interface SessionOwner {
  tenantSlug: string;
  userId: number;
}

let activeOwner: SessionOwner | null = null;

export function setActiveSessionOwner(owner: SessionOwner | null): void {
  activeOwner = owner ? { tenantSlug: owner.tenantSlug, userId: owner.userId } : null;
}

export function getActiveSessionOwner(): SessionOwner | null {
  return activeOwner;
}

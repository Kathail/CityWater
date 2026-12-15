import { useEffect, useRef, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { drainQueue, setActiveSessionOwner } from "../../lib/offline";
import { useAuth } from "./useAuth";

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, tenant, isLoading, isFetched, error } = useAuth();
  const drainedOwnerKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (tenant?.slug && user?.id !== undefined) {
      setActiveSessionOwner({ tenantSlug: tenant.slug, userId: user.id });
      const ownerKey = `${tenant.slug}:${user.id}`;
      if (drainedOwnerKeyRef.current !== ownerKey) {
        drainedOwnerKeyRef.current = ownerKey;
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          void drainQueue();
        }
      }
    } else if (error || (isFetched && !user)) {
      drainedOwnerKeyRef.current = null;
    }
  }, [tenant?.slug, user, error, isFetched]);

  if (isLoading || !isFetched) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-400">Loading…</div>
    );
  }

  if (error || !user) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}

import { useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router-dom";
import { clearSessionCaches } from "../../lib/offline";
import { useAuth } from "./useAuth";

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading, isFetched, error } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    function onUnauthorized() {
      void clearSessionCaches().finally(() => {
        queryClient.clear();
        navigate("/login", { replace: true });
      });
    }
    window.addEventListener("citywater:unauthorized", onUnauthorized);
    return () => window.removeEventListener("citywater:unauthorized", onUnauthorized);
  }, [navigate, queryClient]);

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

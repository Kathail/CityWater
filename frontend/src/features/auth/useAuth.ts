import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { setActiveSessionOwner } from "../../lib/offline";
import { fetchMe, type AuthEnvelope } from "./api";

export const ME_QUERY_KEY = ["me"] as const;

export function useAuth() {
  const { data, isLoading, error, isFetched } = useQuery<AuthEnvelope, Error>({
    queryKey: ME_QUERY_KEY,
    queryFn: fetchMe,
    retry: false,
    staleTime: Infinity,
  });

  useEffect(() => {
    if (data?.tenant?.slug && data?.user?.id !== undefined) {
      setActiveSessionOwner({ tenantSlug: data.tenant.slug, userId: data.user.id });
    } else if (error || (isFetched && !data)) {
      setActiveSessionOwner(null);
    }
  }, [data, error, isFetched]);

  return {
    user: data?.user,
    tenant: data?.tenant,
    isLoading,
    isFetched,
    error,
  };
}

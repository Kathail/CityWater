import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type InspectionListParams,
  type InspectionListResponse,
  type InspectionRead,
  getInspection,
  listInspections,
  updateInspection,
} from "./api";

export function useInspections(params: InspectionListParams, enabled: boolean = true) {
  return useQuery<InspectionListResponse, Error>({
    queryKey: ["inspections", params],
    queryFn: () => listInspections(params),
    placeholderData: (prev) => prev,
    enabled,
  });
}

export function useInspection(n: string | undefined) {
  return useQuery<InspectionRead, Error>({
    queryKey: ["inspection", n],
    queryFn: () => getInspection(n!),
    enabled: !!n,
  });
}

export function useUpdateInspection(n: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Parameters<typeof updateInspection>[1]) => updateInspection(n, patch),
    onSuccess: (next) => {
      queryClient.setQueryData(["inspection", n], next);
      queryClient.invalidateQueries({ queryKey: ["inspections"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
}

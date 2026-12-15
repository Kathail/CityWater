import { apiJson } from "./apiClient";
import type { WoPriority, WorkOrderDetail } from "../features/work-orders/api";

export interface ContractorRead {
  id: number;
  name: string;
  trade: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  active_po_number: string | null;
  contract_ref: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContractorListResponse {
  items: ContractorRead[];
  total: number;
}

export interface ContractorListParams {
  trade?: string;
  active?: boolean;
  q?: string;
}

export interface ContractorCreateInput {
  name: string;
  trade: string;
  contact_name?: string | null;
  phone?: string | null;
  email?: string | null;
  active_po_number?: string | null;
  contract_ref?: string | null;
  notes?: string | null;
  is_active?: boolean;
}

export type ContractorUpdateInput = Partial<ContractorCreateInput>;

/**
 * Phase 3B contracting fields returned on WorkOrderRead payloads by the backend
 * (`/api/v1/work-orders/<wo_number>`). Kept as an additive interface here so
 * `features/work-orders/api.ts` stays conflict-free with parallel branches.
 */
export interface WorkOrderContractingFields {
  contractor_id?: number | null;
  contractor_name?: string | null;
  po_number?: string | null;
  quoted_cost?: string | null;
  invoiced_cost?: string | null;
  contractor_signed_off_at?: string | null;
  contractor_signed_off_by?: number | null;
}

export type WorkOrderWithContracting = WorkOrderDetail & WorkOrderContractingFields;

export interface WorkOrderContractingUpdateInput {
  contractor_id?: number | null;
  po_number?: string | null;
  quoted_cost?: string | number | null;
  invoiced_cost?: string | number | null;
}

export interface ContractorSignOffInput {
  invoiced_cost?: string | number | null;
  note?: string | null;
}

export interface SpawnRestorationInput {
  title?: string;
  description?: string;
  priority?: WoPriority;
  scheduled_for?: string | null;
  due_by?: string | null;
  contractor_id?: number | null;
  po_number?: string | null;
  quoted_cost?: string | number | null;
  surface_type: string;
  dimensions?: string | null;
  notes?: string | null;
}

export const CONTRACTOR_TRADES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "paving", label: "Paving & Asphalt" },
  { value: "concrete_curb", label: "Concrete & Curb" },
  { value: "landscaping_sod", label: "Topsoil & Sod Restoration" },
  { value: "hydrovac", label: "Hydrovac / Daylight" },
  { value: "cctv_cipp", label: "CCTV & CIPP Lining" },
  { value: "excavation", label: "Excavation & Trenching" },
  { value: "electrical", label: "Electrical & SCADA" },
  { value: "plumbing", label: "Plumbing & Mechanical" },
  { value: "traffic_control", label: "Traffic Control" },
  { value: "general", label: "General Utility Contractor" },
];

export function formatTradeLabel(trade: string): string {
  const match = CONTRACTOR_TRADES.find((t) => t.value === trade);
  if (match) return match.label;
  return trade.replace(/_/g, " ");
}

export function listContractors(
  params: ContractorListParams = {},
): Promise<ContractorListResponse> {
  const search = new URLSearchParams();
  if (params.trade) search.set("trade", params.trade);
  if (params.active !== undefined) search.set("active", params.active ? "true" : "false");
  if (params.q && params.q.trim()) search.set("q", params.q.trim());
  const qs = search.toString();
  return apiJson<ContractorListResponse>(`/api/v1/contractors${qs ? `?${qs}` : ""}`);
}

export function getContractor(contractorId: number): Promise<ContractorRead> {
  return apiJson<ContractorRead>(`/api/v1/contractors/${encodeURIComponent(String(contractorId))}`);
}

export function createContractor(input: ContractorCreateInput): Promise<ContractorRead> {
  return apiJson<ContractorRead>("/api/v1/contractors", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateContractor(
  contractorId: number,
  input: ContractorUpdateInput,
): Promise<ContractorRead> {
  return apiJson<ContractorRead>(
    `/api/v1/contractors/${encodeURIComponent(String(contractorId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

export function deleteContractor(contractorId: number): Promise<void> {
  return apiJson<void>(`/api/v1/contractors/${encodeURIComponent(String(contractorId))}`, {
    method: "DELETE",
  });
}

export function updateWorkOrderContracting(
  woNumber: string,
  input: WorkOrderContractingUpdateInput,
): Promise<WorkOrderWithContracting> {
  return apiJson<WorkOrderWithContracting>(`/api/v1/work-orders/${encodeURIComponent(woNumber)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function signOffWorkOrderContractor(
  woNumber: string,
  input: ContractorSignOffInput = {},
): Promise<WorkOrderWithContracting> {
  return apiJson<WorkOrderWithContracting>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/sign-off-contractor`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function spawnRestorationWorkOrder(
  woNumber: string,
  input: SpawnRestorationInput,
): Promise<WorkOrderWithContracting> {
  return apiJson<WorkOrderWithContracting>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/spawn-restoration`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function contractorPacketPdfUrl(woNumber: string): string {
  return `/api/v1/work-orders/${encodeURIComponent(woNumber)}/contractor-packet.pdf`;
}

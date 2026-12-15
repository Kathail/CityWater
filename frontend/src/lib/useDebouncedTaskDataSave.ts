import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { TaskData } from "../features/tasks/TaskFormRenderer";
import { isOfflineQueuedError } from "./apiClient";
import { showToast } from "./toast";
import { translateApiError } from "./translateApiError";

export type TaskSaveStatus = "idle" | "saving" | "saved" | "queued" | "error";

export interface UseDebouncedTaskDataSaveOptions<T extends { task_data: TaskData }> {
  queryKey: QueryKey;
  save: (taskData: TaskData) => Promise<T>;
  debounceMs?: number;
  invalidateKeys?: QueryKey[];
}

export interface UseDebouncedTaskDataSaveResult {
  handleTaskChange: (next: TaskData) => void;
  status: TaskSaveStatus;
  savedAt: Date | null;
  errorMessage: string | null;
  isDirty: boolean;
}

/**
 * Shared debounced `task_data` persistence hook for Work Orders,
 * Inspections, and Service Requests.
 *
 * Uses a monotonic revision counter so an in-flight PATCH response from an
 * older edit never clobbers newer local edits. Rolls back & invalidates the
 * query cache on real server errors, and treats offline-queued writes
 * (`OfflineQueuedError`) as an informational `"queued"` state instead of a
 * failure alert.
 */
export function useDebouncedTaskDataSave<T extends { task_data: TaskData }>({
  queryKey,
  save,
  debounceMs = 600,
  invalidateKeys,
}: UseDebouncedTaskDataSaveOptions<T>): UseDebouncedTaskDataSaveResult {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<TaskSaveStatus>("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revisionRef = useRef(0);
  const snapshotRef = useRef<T | undefined>(undefined);
  const mountedRef = useRef(true);

  const saveRef = useRef(save);
  saveRef.current = save;
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;
  const invalidateKeysRef = useRef(invalidateKeys);
  invalidateKeysRef.current = invalidateKeys;

  const queryKeyIdentity = JSON.stringify(queryKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // Reset pending state when navigating to a different record.
  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    revisionRef.current += 1;
    snapshotRef.current = undefined;
    setStatus("idle");
    setSavedAt(null);
    setErrorMessage(null);
    setIsDirty(false);
  }, [queryKeyIdentity]);

  const handleTaskChange = useCallback(
    (next: TaskData) => {
      const key = queryKeyRef.current;
      // Capture the clean server snapshot once at the start of an edit burst.
      if (snapshotRef.current === undefined) {
        snapshotRef.current = queryClient.getQueryData<T>(key);
      }

      // Optimistic cache write for instant UI feedback across form, procedure
      // runner, and smart-comment chips.
      queryClient.setQueryData<T>(key, (prev) => (prev ? { ...prev, task_data: next } : prev));

      const rev = ++revisionRef.current;
      setIsDirty(true);
      setStatus("saving");
      setErrorMessage(null);

      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(async () => {
        timerRef.current = null;
        try {
          const updated = await saveRef.current(next);
          if (!mountedRef.current || rev !== revisionRef.current) return;
          snapshotRef.current = updated;
          queryClient.setQueryData<T>(key, updated);
          setSavedAt(new Date());
          setStatus("saved");
          setIsDirty(false);
          for (const invKey of invalidateKeysRef.current ?? []) {
            queryClient.invalidateQueries({ queryKey: invKey });
          }
        } catch (err) {
          if (!mountedRef.current || rev !== revisionRef.current) return;
          if (isOfflineQueuedError(err)) {
            // Keep the optimistic value in cache; mutation is persisted in IDB.
            snapshotRef.current = undefined;
            setStatus("queued");
            setErrorMessage(null);
            setIsDirty(false);
            showToast({ tone: "info", message: err.message });
            return;
          }
          // Real server error: roll back optimistic edit and refetch fresh state.
          if (snapshotRef.current !== undefined) {
            queryClient.setQueryData<T>(key, snapshotRef.current);
          }
          snapshotRef.current = undefined;
          queryClient.invalidateQueries({ queryKey: key });
          const msg = translateApiError(err);
          setStatus("error");
          setErrorMessage(msg);
          setIsDirty(false);
        }
      }, debounceMs);
    },
    [debounceMs, queryClient],
  );

  return { handleTaskChange, status, savedAt, errorMessage, isDirty };
}

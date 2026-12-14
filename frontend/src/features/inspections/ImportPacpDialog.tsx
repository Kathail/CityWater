import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { translateApiError } from "../../lib/translateApiError";
import { importPacp, type InspectionRead } from "./api";

interface Props {
  onClose: () => void;
}

export function ImportPacpDialog({ onClose }: Props) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { slug } = useParams<{ slug: string }>();
  const [file, setFile] = useState<File | null>(null);
  const [assetUid, setAssetUid] = useState("");
  const [woNumber, setWoNumber] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const upload = useMutation<InspectionRead, Error>({
    mutationFn: () => {
      if (!file) throw new Error("Pick a file first");
      return importPacp(file, {
        asset_uid: assetUid || undefined,
        work_order_number: woNumber || undefined,
      });
    },
    onSuccess: (ins) => {
      queryClient.invalidateQueries({ queryKey: ["inspections"] });
      navigate(`/${slug}/inspections/${ins.inspection_number}`);
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    upload.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Import PACP survey"
      maxWidthClass="max-w-md"
      dismissible={!upload.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <p className="text-xs text-slate-400">
          WinCan-style XML or JSON. Validated against the PACP code catalog.
        </p>

        <label className="block">
          <span className="text-xs text-slate-300">File</span>
          <input
            type="file"
            accept=".xml,.json,application/xml,text/xml,application/json"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="mt-1 block w-full text-sm"
          />
        </label>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-slate-300">Asset UID (optional)</span>
            <input
              value={assetUid}
              onChange={(e) => setAssetUid(e.target.value)}
              placeholder="MH-00001"
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Linked WO (optional)</span>
            <input
              value={woNumber}
              onChange={(e) => setWoNumber(e.target.value)}
              placeholder="WO-2026-00001"
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!file || upload.isPending}>
            {upload.isPending ? "Importing…" : "Import"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

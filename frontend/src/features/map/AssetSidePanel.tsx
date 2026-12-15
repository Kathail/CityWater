import { Link, useParams } from "react-router-dom";
import { PRIORITY_TEXT } from "../../lib/theme";

export type ClickedFeature =
  | {
      kind: "asset";
      asset_uid: string;
      class_code: string;
      domain: string;
      status: string;
      condition: number | null;
    }
  | {
      kind: "work_order";
      wo_number: string;
      title: string;
      category: string;
      priority: string;
      status: string;
      asset_uid: string | null;
    }
  | {
      kind: "service_request";
      sr_number: string;
      category: string;
      priority: string;
      status: string;
      reported_address: string | null;
      asset_uid: string | null;
    };

interface Props {
  feature: ClickedFeature;
  onClose: () => void;
}

export function AssetSidePanel({ feature, onClose }: Props) {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");

  if (feature.kind === "work_order") {
    return (
      <PanelShell onClose={onClose} eyebrow="WORK ORDER" title={feature.wo_number}>
        <p className="text-sm text-slate-200">{feature.title}</p>
        <dl className="mt-3 grid grid-cols-2 gap-y-1 text-sm">
          <Tag label="Status" value={feature.status} />
          <Tag label="Priority" value={feature.priority} priority={feature.priority} />
          <Tag label="Category" value={feature.category} />
          {feature.asset_uid && (
            <Tag
              label="Asset"
              valueNode={
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
                  className="font-mono hover:text-cyan-100"
                >
                  {feature.asset_uid}
                </Link>
              }
            />
          )}
        </dl>
        <Link
          to={`/${encSlug}/work-orders/${encodeURIComponent(feature.wo_number)}`}
          className="mt-4 inline-block text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open work order →
        </Link>
      </PanelShell>
    );
  }

  if (feature.kind === "service_request") {
    return (
      <PanelShell onClose={onClose} eyebrow="SERVICE REQUEST" title={feature.sr_number}>
        <dl className="mt-1 grid grid-cols-2 gap-y-1 text-sm">
          <Tag label="Category" value={feature.category} />
          <Tag label="Priority" value={feature.priority} priority={feature.priority} />
          <Tag label="Status" value={feature.status} />
          {feature.reported_address && <Tag label="Reported at" value={feature.reported_address} />}
          {feature.asset_uid && (
            <Tag
              label="Asset"
              valueNode={
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
                  className="font-mono hover:text-cyan-100"
                >
                  {feature.asset_uid}
                </Link>
              }
            />
          )}
        </dl>
        <Link
          to={`/${encSlug}/service-requests/${encodeURIComponent(feature.sr_number)}`}
          className="mt-4 inline-block text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open service request →
        </Link>
      </PanelShell>
    );
  }

  // Asset
  return (
    <PanelShell
      onClose={onClose}
      eyebrow={(feature.domain || "ASSET").toUpperCase()}
      title={feature.asset_uid}
    >
      <p className="text-xs text-slate-400">{feature.class_code}</p>
      <dl className="mt-3 grid grid-cols-2 gap-y-1 text-sm">
        <Tag label="Status" value={feature.status} />
        <Tag label="Condition" value={feature.condition ?? "—"} />
      </dl>
      <div className="mt-4 flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/${encSlug}/work-orders?new=1&asset_uid=${encodeURIComponent(feature.asset_uid)}`}
            className="btn-primary btn-sm"
          >
            + Create WO
          </Link>
          <Link
            to={`/${encSlug}/inspections?new=1&asset_uid=${encodeURIComponent(feature.asset_uid)}`}
            className="btn-secondary btn-sm"
          >
            + Log inspection
          </Link>
        </div>
        <Link
          to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
          className="text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open asset details →
        </Link>
        <Link
          to={`/${encSlug}/work-orders?asset_uid=${encodeURIComponent(feature.asset_uid)}`}
          className="text-sm text-slate-300 hover:text-cyan-100 hover:underline"
        >
          View work orders for this asset →
        </Link>
      </div>
    </PanelShell>
  );
}

function PanelShell({
  onClose,
  eyebrow,
  title,
  children,
}: {
  onClose: () => void;
  eyebrow: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <aside
      // Bottom sheet on mobile, side panel on desktop. Mobile gets
      // edge-to-edge (minus 8px) anchored bottom, max-height 60vh with
      // overflow-y so a long body still scrolls within the sheet
      // instead of pushing the map off-screen.
      className="absolute inset-x-2 bottom-2 z-10 max-h-[60vh] overflow-y-auto rounded-md border border-slate-700 bg-slate-900 p-4 md:inset-x-auto md:bottom-auto md:right-4 md:top-16 md:max-h-[calc(100%-5rem)] md:w-80 md:overflow-y-auto"
      role="region"
      aria-label="Selected feature"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            {eyebrow}
          </p>
          <h3 className="font-mono text-base text-slate-100">{title}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded border border-slate-800 text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100"
        >
          <span aria-hidden="true">✕</span>
        </button>
      </header>
      {children}
    </aside>
  );
}

function Tag({
  label,
  value,
  valueNode,
  priority,
}: {
  label: string;
  value?: string | number;
  valueNode?: React.ReactNode;
  priority?: string;
}) {
  const cls = priority ? (PRIORITY_TEXT[priority] ?? "text-slate-100") : "text-slate-100";
  return (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className={cls}>{valueNode ?? String(value ?? "")}</dd>
    </>
  );
}

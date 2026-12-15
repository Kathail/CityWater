import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { translateApiError } from "../../lib/translateApiError";
import { getTaskDefinition, type TaskDefinitionRead } from "../tasks/api";

const STATUS_TONE: Record<string, PillTone> = {
  draft: "muted",
  active: "success",
  archived: "neutral",
};

export function AdminTaskDefinitionDetailPage() {
  const { slug, code } = useParams<{ slug: string; code: string }>();

  const query = useQuery<TaskDefinitionRead, Error>({
    queryKey: ["task-definitions", code],
    queryFn: () => getTaskDefinition(code!),
    enabled: !!code,
  });

  if (query.isLoading) return <LoadingState />;
  if (query.isError) {
    return (
      <ErrorState
        message={translateApiError(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const td = query.data;
  if (!td) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-dashed border-slate-800 pb-4">
        <div>
          <Link
            to={`/${encodeURIComponent(slug ?? "")}/admin/task-definitions`}
            className="text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-signal hover:underline"
          >
            ← Back to task definitions
          </Link>
          <h2 className="mt-1 text-xl font-semibold text-slate-100">{td.title}</h2>
          <p className="mt-0.5 font-mono text-xs text-slate-400">
            {td.code} · v{td.version} · produces {td.produces}
            {td.default_domain ? ` · ${td.default_domain}` : ""}
          </p>
        </div>
        <StatusPill tone={STATUS_TONE[td.status] ?? "muted"}>{td.status}</StatusPill>
      </div>

      {td.summary && <p className="text-sm text-slate-300">{td.summary}</p>}

      <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-2">
        <h3 className="section-label">Form fields ({td.form.length})</h3>
        {td.form.length === 0 ? (
          <p className="text-sm text-slate-400">No form fields defined.</p>
        ) : (
          <ul className="divide-y divide-slate-800 text-sm">
            {td.form.map((field) => (
              <li
                key={field.id}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2"
              >
                <div>
                  <span className="font-medium text-slate-100">{field.label}</span>
                  <span className="ml-2 font-mono text-xs text-slate-400">{field.id}</span>
                </div>
                <span className="font-mono text-xs text-slate-400">
                  {field.type}
                  {field.required_for_complete ? " · required" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {td.procedure?.steps && td.procedure.steps.length > 0 && (
        <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-2">
          <h3 className="section-label">Procedure steps ({td.procedure.steps.length})</h3>
          <ol className="space-y-2 text-sm text-slate-200">
            {td.procedure.steps.map((step) => (
              <li key={step.n} className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <p className="font-medium text-slate-100">
                  {step.n}. {step.title}
                </p>
                {step.detail && <p className="mt-1 text-xs text-slate-400">{step.detail}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

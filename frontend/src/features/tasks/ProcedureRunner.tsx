import { type Procedure, type ProcedureStep, type TaskDefinitionRead } from "./api";
import { autoChecked, getStepState, isStepChecked, type StepState } from "./stepState";

/**
 * Renders the task definition's procedure as a checklist.
 *
 * Each step's checkmark reflects either:
 *   - `auto_complete_when` evaluating true against the current task_data
 *   - or a manual override stored in `task_data._steps[n]`
 *
 * Manual checks persist back via `onChange`. Auto-checks aren't persisted —
 * if the underlying answer changes, the check follows.
 */

interface Props {
  task: TaskDefinitionRead;
  taskData: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}

export function ProcedureRunner({ task, taskData, onChange }: Props) {
  const proc = task.procedure ?? ({} as Procedure);
  const steps = proc.steps ?? [];
  const stepState = getStepState(taskData);

  function toggleManual(step: ProcedureStep) {
    const currentlyChecked = isStepChecked(step, taskData);
    const nextState: StepState = {
      ...stepState,
      [step.n]: !currentlyChecked,
    };
    onChange({ ...taskData, _steps: nextState });
  }

  if (steps.length === 0 && !proc.preconditions?.length && !proc.ppe?.length) {
    return null;
  }

  return (
    <section className="surface space-y-4 p-4">
      <h2 className="section-label">Procedure</h2>

      {(proc.preconditions ?? []).length > 0 && (
        <Block label="Preconditions">
          <ul className="space-y-1 text-sm text-slate-300">
            {proc.preconditions!.map((p, i) => (
              <li key={i}>• {p}</li>
            ))}
          </ul>
        </Block>
      )}

      {(proc.ppe ?? []).length > 0 && (
        <Block label="PPE">
          <p className="text-sm text-slate-300">{proc.ppe!.join(", ")}</p>
        </Block>
      )}

      {(proc.tools_materials ?? []).length > 0 && (
        <Block label="Tools / Materials">
          <ul className="space-y-1 text-sm text-slate-300">
            {proc.tools_materials!.map((t, i) => (
              <li key={i}>
                {t.qty} × {t.item}
              </li>
            ))}
          </ul>
        </Block>
      )}

      {steps.length > 0 && (
        <div>
          <p className="mb-2 section-label">Steps</p>
          <ol className="space-y-2">
            {steps.map((step) => {
              const checked = isStepChecked(step, taskData);
              const overridden = stepState[step.n] !== undefined && stepState[step.n] !== null;
              const wouldAuto = autoChecked(step, taskData);
              return (
                <li key={step.n}>
                  <button
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggleManual(step)}
                    className={`flex w-full items-start gap-3 rounded-md border p-3 text-left transition-colors ${
                      checked
                        ? "border-signal/40 bg-signal/10 hover:border-signal"
                        : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                    }`}
                  >
                    <span
                      className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded ${
                        checked ? "bg-signal/20 text-white" : "border border-slate-600"
                      }`}
                      aria-hidden
                    >
                      {checked ? "✓" : ""}
                    </span>
                    <div className="flex-1">
                      <p className="text-sm text-slate-100">
                        <span className="text-slate-400">{step.n}.</span> {step.title}
                        {overridden && wouldAuto !== checked && (
                          <span className="ml-2 text-xs text-slate-400">(override)</span>
                        )}
                      </p>
                      {step.detail && <p className="mt-1 text-xs text-slate-400">{step.detail}</p>}
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {(proc.regulatory ?? []).length > 0 && (
        <Block label="Regulatory">
          <ul className="space-y-1 text-xs text-slate-400">
            {proc.regulatory!.map((r, i) => (
              <li key={i}>
                <span className="font-mono">{r.jurisdiction}</span> · {r.ref}
              </li>
            ))}
          </ul>
        </Block>
      )}
    </section>
  );
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 section-label">{label}</p>
      {children}
    </div>
  );
}

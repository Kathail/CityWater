import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import {
  DEFAULT_CALLER_TEMPLATES,
  type CallerNotification,
  type CallerNotificationChannel,
  type CallerTemplate,
  type IncomingQueueItem,
  type NotifyCallerInput,
} from "./dispatchPanelTypes";

export interface CallerUpdateModalProps {
  open: boolean;
  onClose: () => void;
  serviceRequest: IncomingQueueItem | null;
  /** Optional server-provided templates; falls back to the 5 standard dispatch templates. */
  templates?: readonly CallerTemplate[];
  /** Prior sent updates for this service request. */
  history?: readonly CallerNotification[];
  historyLoading?: boolean;
  submitting?: boolean;
  error?: string | null;
  readOnly?: boolean;
  onSubmit: (srNumber: string, input: NotifyCallerInput) => void | Promise<void>;
}

const DELIVERY_STATUS_TONE: Record<string, PillTone> = {
  sent: "success",
  delivered: "success",
  logged: "info",
  queued: "warning",
  failed: "danger",
};

function formatEtaText(etaMinutesRaw: string): string {
  const parsed = Number.parseInt(etaMinutesRaw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return "shortly";
  }
  if (parsed < 60) {
    return `${parsed} min`;
  }
  const hours = Math.floor(parsed / 60);
  const mins = parsed % 60;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

function interpolateTemplate(
  raw: string,
  ctx: {
    srNumber: string;
    callerName: string;
    address: string;
    crewName: string;
    etaText: string;
  },
): string {
  return raw
    .replace(/\{\{sr_number\}\}/g, ctx.srNumber)
    .replace(/\{\{caller_name\}\}/g, ctx.callerName)
    .replace(/\{\{address\}\}/g, ctx.address)
    .replace(/\{\{crew_name\}\}/g, ctx.crewName)
    .replace(/\{\{eta\}\}/g, ctx.etaText);
}

function defaultChannelForSr(sr: IncomingQueueItem | null): CallerNotificationChannel {
  if (!sr) return "sms";
  if (sr.caller_phone) return "sms";
  if (sr.caller_email) return "email";
  return "sms";
}

function defaultRecipientForChannel(
  sr: IncomingQueueItem | null,
  channel: CallerNotificationChannel,
): string {
  if (!sr) return "";
  return channel === "sms" ? (sr.caller_phone ?? "") : (sr.caller_email ?? "");
}

export function CallerUpdateModal({
  open,
  onClose,
  serviceRequest,
  templates,
  history = [],
  historyLoading = false,
  submitting = false,
  error = null,
  readOnly = false,
  onSubmit,
}: CallerUpdateModalProps) {
  const activeTemplates = useMemo<readonly CallerTemplate[]>(
    () => (templates && templates.length > 0 ? templates : DEFAULT_CALLER_TEMPLATES),
    [templates],
  );

  const recipientId = useId();
  const recipientErrorId = useId();
  const crewNameId = useId();
  const etaId = useId();
  const subjectId = useId();
  const subjectErrorId = useId();
  const bodyId = useId();
  const bodyErrorId = useId();

  const [channel, setChannel] = useState<CallerNotificationChannel>("sms");
  const [templateCode, setTemplateCode] = useState<string>(activeTemplates[0]?.code ?? "received");
  const [recipient, setRecipient] = useState<string>("");
  const [crewName, setCrewName] = useState<string>("");
  const [etaMinutes, setEtaMinutes] = useState<string>("20");
  const [subject, setSubject] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [manualEdits, setManualEdits] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<{
    recipient?: string;
    subject?: string;
    body?: string;
  }>({});

  const selectedTemplate = useMemo(
    () => activeTemplates.find((t) => t.code === templateCode) ?? activeTemplates[0],
    [activeTemplates, templateCode],
  );

  // Initialize fields whenever the modal opens for a service request.
  useEffect(() => {
    if (!open || !serviceRequest) return;
    const initialChannel = defaultChannelForSr(serviceRequest);
    const initialCrew = serviceRequest.nearest_crews[0]?.crew_name ?? "CityWater Field Crew";
    const initialTemplate = activeTemplates[0];
    setChannel(initialChannel);
    setTemplateCode(initialTemplate?.code ?? "received");
    setRecipient(defaultRecipientForChannel(serviceRequest, initialChannel));
    setCrewName(initialCrew);
    setEtaMinutes("20");
    setManualEdits(false);
    setValidationError({});
  }, [open, serviceRequest, activeTemplates]);

  // Keep subject and message preview in sync with selected template / channel / crew / ETA
  // unless the dispatcher manually edited the message body or subject.
  useEffect(() => {
    if (!open || !serviceRequest || !selectedTemplate || manualEdits) return;
    const ctx = {
      srNumber: serviceRequest.sr_number,
      callerName: serviceRequest.caller_name?.trim() || "Resident",
      address: serviceRequest.reported_address?.trim() || "your reported location",
      crewName: crewName.trim() || "CityWater Field Crew",
      etaText: formatEtaText(etaMinutes),
    };
    setSubject(interpolateTemplate(selectedTemplate.subject, ctx));
    const rawBody = channel === "sms" ? selectedTemplate.body_sms : selectedTemplate.body_email;
    setBody(interpolateTemplate(rawBody, ctx));
  }, [open, serviceRequest, selectedTemplate, channel, crewName, etaMinutes, manualEdits]);

  if (!serviceRequest) {
    return null;
  }

  const handleChannelChange = (next: CallerNotificationChannel) => {
    if (next === channel) return;
    setChannel(next);
    setRecipient(defaultRecipientForChannel(serviceRequest, next));
    setManualEdits(false);
    setValidationError({});
  };

  const handleSelectTemplate = (code: string) => {
    setTemplateCode(code);
    if (code === "shutoff_notice" && etaMinutes === "20") {
      setEtaMinutes("60");
    }
    setManualEdits(false);
    setValidationError({});
  };

  const handleResetToTemplate = () => {
    setManualEdits(false);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly || submitting) return;

    const nextErrors: { recipient?: string; subject?: string; body?: string } = {};
    const trimmedRecipient = recipient.trim();
    const trimmedSubject = subject.trim();
    const trimmedBody = body.trim();

    if (!trimmedRecipient) {
      nextErrors.recipient =
        channel === "sms"
          ? "Caller phone number is required."
          : "Caller email address is required.";
    }
    if (channel === "email" && !trimmedSubject) {
      nextErrors.subject = "Email subject is required.";
    }
    if (!trimmedBody) {
      nextErrors.body = "Message content is required.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setValidationError(nextErrors);
      return;
    }

    setValidationError({});
    const parsedEta = Number.parseInt(etaMinutes, 10);
    const payload: NotifyCallerInput = {
      channel,
      template_code: selectedTemplate?.code ?? templateCode,
      recipient: trimmedRecipient,
      body: trimmedBody,
      eta_minutes: Number.isFinite(parsedEta) && parsedEta > 0 ? parsedEta : null,
      crew_name: crewName.trim() || null,
      ...(channel === "email" ? { subject: trimmedSubject } : {}),
    };
    void onSubmit(serviceRequest.sr_number, payload);
  };

  const smsCharCount = body.length;
  const smsSegments = Math.max(1, Math.ceil(smsCharCount / 160));

  return (
    <Modal
      open={open}
      onClose={onClose}
      eyebrow="Caller Communications"
      title={`Notify Caller · ${serviceRequest.sr_number}`}
      maxWidthClass="max-w-2xl"
      dismissible={!submitting}
    >
      <div className="space-y-4">
        {/* SR context strip */}
        <div className="rounded border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-100">
              {serviceRequest.reported_address ?? "Address not provided"}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {serviceRequest.caller_name ?? "Unnamed caller"}
            </span>
          </div>
        </div>

        {error && <Alert variant="error">{error}</Alert>}

        {!readOnly && (
          <form onSubmit={handleSubmit} noValidate className="space-y-3">
            {/* Channel toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="section-label">Channel</span>
              <div
                role="group"
                aria-label="Notification channel"
                className="inline-flex rounded border border-slate-800 bg-slate-950 p-0.5"
              >
                {(
                  [
                    { id: "sms", label: "SMS" },
                    { id: "email", label: "Email" },
                  ] as const
                ).map((opt) => {
                  const active = channel === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleChannelChange(opt.id)}
                      className={`rounded px-3 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                        active
                          ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                          : "text-slate-300 hover:text-slate-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 1-tap template chips */}
            <div>
              <p className="section-label mb-1.5">Quick Templates</p>
              <div
                role="group"
                aria-label="Caller update templates"
                className="flex flex-wrap gap-1.5"
              >
                {activeTemplates.map((tpl) => {
                  const active = tpl.code === selectedTemplate?.code;
                  return (
                    <button
                      key={tpl.code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectTemplate(tpl.code)}
                      className={`rounded border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                        active
                          ? "border-signal/50 bg-signal/15 text-signal"
                          : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                      }`}
                    >
                      {tpl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Recipient + Crew Name + ETA */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-1">
                <label htmlFor={recipientId} className="section-label block">
                  {channel === "sms" ? "Recipient Phone" : "Recipient Email"}
                </label>
                <input
                  id={recipientId}
                  type={channel === "sms" ? "tel" : "email"}
                  data-autofocus
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value);
                    if (validationError.recipient) {
                      setValidationError((prev) => ({ ...prev, recipient: undefined }));
                    }
                  }}
                  placeholder={channel === "sms" ? "+1 (705) 555-0142" : "resident@example.com"}
                  aria-invalid={Boolean(validationError.recipient)}
                  aria-describedby={validationError.recipient ? recipientErrorId : undefined}
                  className="input font-mono text-xs"
                />
                {validationError.recipient && (
                  <p id={recipientErrorId} className="mt-1 text-xs text-rose-300">
                    {validationError.recipient}
                  </p>
                )}
              </div>

              <div className="sm:col-span-1">
                <label htmlFor={crewNameId} className="section-label block">
                  Crew Name
                </label>
                <input
                  id={crewNameId}
                  type="text"
                  value={crewName}
                  onChange={(e) => setCrewName(e.target.value)}
                  placeholder="Water Crew A"
                  className="input text-xs"
                />
              </div>

              <div className="sm:col-span-1">
                <label htmlFor={etaId} className="section-label block">
                  ETA (Minutes)
                </label>
                <input
                  id={etaId}
                  type="number"
                  min={1}
                  max={1440}
                  value={etaMinutes}
                  onChange={(e) => setEtaMinutes(e.target.value)}
                  placeholder="20"
                  className="input font-mono text-xs"
                />
              </div>
            </div>

            {/* Email subject */}
            {channel === "email" && (
              <div>
                <label htmlFor={subjectId} className="section-label block">
                  Email Subject
                </label>
                <input
                  id={subjectId}
                  type="text"
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setManualEdits(true);
                    if (validationError.subject) {
                      setValidationError((prev) => ({ ...prev, subject: undefined }));
                    }
                  }}
                  aria-invalid={Boolean(validationError.subject)}
                  aria-describedby={validationError.subject ? subjectErrorId : undefined}
                  className="input text-sm"
                />
                {validationError.subject && (
                  <p id={subjectErrorId} className="mt-1 text-xs text-rose-300">
                    {validationError.subject}
                  </p>
                )}
              </div>
            )}

            {/* Message preview */}
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={bodyId} className="section-label block">
                  Message Preview
                </label>
                <div className="flex items-center gap-2">
                  {manualEdits && (
                    <button
                      type="button"
                      onClick={handleResetToTemplate}
                      className="font-mono text-[10px] uppercase tracking-wider text-signal hover:underline"
                    >
                      Reset to template
                    </button>
                  )}
                  {channel === "sms" && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      {smsCharCount} chars · {smsSegments} SMS{" "}
                      {smsSegments === 1 ? "segment" : "segments"}
                    </span>
                  )}
                </div>
              </div>
              <textarea
                id={bodyId}
                rows={channel === "email" ? 5 : 3}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setManualEdits(true);
                  if (validationError.body) {
                    setValidationError((prev) => ({ ...prev, body: undefined }));
                  }
                }}
                aria-invalid={Boolean(validationError.body)}
                aria-describedby={validationError.body ? bodyErrorId : undefined}
                className="input font-sans text-sm"
              />
              {validationError.body && (
                <p id={bodyErrorId} className="mt-1 text-xs text-rose-300">
                  {validationError.body}
                </p>
              )}
            </div>

            {/* Action footer - single #67e8f9 primary CTA */}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
              <Button variant="ghost" onClick={onClose} disabled={submitting}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting}>
                {submitting
                  ? "Sending…"
                  : channel === "sms"
                    ? "Send SMS Update"
                    : "Send Email Update"}
              </Button>
            </div>
          </form>
        )}

        {/* Scrollable Notification History */}
        <section
          aria-label="Notification History"
          className="border-t border-dashed border-slate-800 pt-3"
        >
          <div className="mb-2 flex items-baseline justify-between">
            <h3 className="section-label-strong">Notification History</h3>
            <span className="font-mono text-[11px] tabular-nums text-slate-400">
              {history.length} sent
            </span>
          </div>

          {historyLoading ? (
            <LoadingState label="Loading notification history…" />
          ) : history.length === 0 ? (
            <p className="rounded border border-slate-800 bg-slate-950/40 px-3 py-4 text-center text-xs text-slate-400">
              No caller updates sent yet for {serviceRequest.sr_number}.
            </p>
          ) : (
            <ul className="max-h-56 divide-y divide-dashed divide-slate-800 overflow-y-auto rounded border border-slate-800 bg-slate-950/40">
              {history.map((item) => (
                <li key={item.id} className="space-y-1 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={item.channel === "sms" ? "info" : "neutral"}>
                        {item.channel.toUpperCase()}
                      </StatusPill>
                      <StatusPill tone={DELIVERY_STATUS_TONE[item.status] ?? "neutral"} dot>
                        {item.status}
                      </StatusPill>
                      {item.template_code && (
                        <span className="font-mono text-[11px] text-slate-400">
                          {item.template_code.replace(/_/g, " ")}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      {formatDateTime(item.sent_at)}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-slate-300">
                    To: {item.recipient}
                    {item.sent_by_name ? ` · by ${item.sent_by_name}` : ""}
                  </p>
                  {item.subject && (
                    <p className="text-xs font-medium text-slate-200">{item.subject}</p>
                  )}
                  <p className="whitespace-pre-wrap text-xs text-slate-300">{item.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}

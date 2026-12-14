import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { translateApiError } from "../../lib/translateApiError";
import { acceptInvitation } from "./api";

export function AcceptInvitationPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<{
    tenant_slug: string | null;
    email: string;
  } | null>(null);

  const mutate = useMutation({
    mutationFn: () =>
      acceptInvitation({
        token: token ?? "",
        full_name: fullName,
        password,
      }),
    onSuccess: (resp) => {
      setAccepted({ tenant_slug: resp.tenant_slug, email: resp.email });
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  if (!token) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-950 p-4 text-slate-300">
        <div className="surface max-w-md w-full p-6 text-center">
          <p>Missing invitation token.</p>
          <Link to="/login" className="mt-2 inline-block text-sm text-signal hover:underline">
            ← Back to login
          </Link>
        </div>
      </main>
    );
  }

  if (accepted) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-950 p-4">
        <div className="rounded-md border border-signal/30 bg-signal/5 p-6 text-center max-w-md w-full">
          <h1 className="text-xl font-semibold text-slate-100">You're in.</h1>
          <p className="mt-2 text-sm text-slate-300">
            Your CityWater account ({accepted.email}) is ready.
          </p>
          <Button
            type="button"
            onClick={() => {
              if (accepted.tenant_slug) {
                navigate(`/login?slug=${encodeURIComponent(accepted.tenant_slug)}`);
              } else {
                navigate("/login");
              }
            }}
            className="mt-4"
          >
            Continue to login
          </Button>
        </div>
      </main>
    );
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    mutate.mutate();
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-950 p-4 text-slate-100">
      <div className="surface max-w-md w-full p-6">
        <h1 className="text-xl font-semibold text-slate-100">Accept your invitation</h1>
        <p className="mt-1 text-sm text-slate-400">
          Set your name and a password to finish creating your account.
        </p>
        <form onSubmit={onSubmit} className="mt-4 space-y-3 text-sm">
          <label className="block">
            <span className="text-slate-300">Full name</span>
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              minLength={1}
              className="input mt-1"
            />
          </label>
          <label className="block">
            <span className="text-slate-300">Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={12}
              className="input mt-1"
            />
            <span className="mt-1 block text-xs text-slate-400">At least 12 characters.</span>
          </label>
          {errorMessage && <Alert>{errorMessage}</Alert>}
          <Button type="submit" disabled={mutate.isPending} className="w-full">
            {mutate.isPending ? "Creating account…" : "Accept invitation"}
          </Button>
        </form>
      </div>
    </main>
  );
}
